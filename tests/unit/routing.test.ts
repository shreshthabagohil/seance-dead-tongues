/**
 * Routing regressions on the real notes.json: a question must reach the right
 * note and pass the gate. These guard note-content (alias) edits.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { route, buildR1Index } from '../../src/brain/router';
import type { Note } from '../../src/types';

const notes: Note[] = JSON.parse(readFileSync('public/data/notes.json', 'utf-8'));
const index = buildR1Index(notes);
const n7 = notes.find((n) => n.id === 'N7')!;

function top(q: string) {
  const r = route(q, index, n7);
  return { type: r.type, id: r.notes[0]?.id };
}

describe('routing – string questions reach N2', () => {
  it.each([
    'how to count letters in a word?',
    'how do I get the length of a string',
    'how many characters are in a string',
    'how long can a string be',
    'what does the SIZE function return',
    'how do I get a substring',
    'how do I use substr',
    'how do I join strings with concat',
    'how do I reverse a string',
    'how do I duplicate a string with DUPL',
  ])('%s', (q) => {
    expect(top(q)).toEqual({ type: 'BM25_PASS', id: 'N2' });
  });
});

describe('routing – other topics are not hijacked', () => {
  it.each([
    ['what is pattern matching', 'N1'],
    ['who created snobol4', 'N8'],
    ['why did snobol4 decline', 'N9'],
    ['what are keywords', 'N26'],
    ['how do I read input', 'N16'],
    ['what is the null string', 'N23'],
    ['how long is the book', 'N17'],
  ])('%s → %s', (q, id) => {
    expect(top(q)).toEqual({ type: 'BM25_PASS', id });
  });

  it('still fades an out-of-scope question', () => {
    expect(route('what is the capital of France', index, n7).type).toBe('FADE');
  });
});

describe('routing – "how does X work" goes by X, not by the word "work"', () => {
  it.each([
    ['how do arrays work', 'N15'],
    ['how does arithmetic work', 'N6'],
    ['how do tables work', 'N14'],
    ['how does a function work', 'N5'],
    ['how does input work', 'N16'],
    ['how does the goto work', 'N4'],
    ['how does pattern matching work', 'N1'],
  ])('%s → %s', (q, id) => {
    expect(top(q)).toEqual({ type: 'BM25_PASS', id });
  });

  it('answers "how does snobol4 work" with the overview note', () => {
    expect(top('how does snobol4 work')).toEqual({ type: 'OVERVIEW', id: 'N7' });
  });

  it.each([
    'how does it work',
    'how does photosynthesis work',
    'how do vaccines work',
  ])('fades the out-of-scope question: %s', (q) => {
    expect(route(q, index, n7).type).toBe('FADE');
  });
});
