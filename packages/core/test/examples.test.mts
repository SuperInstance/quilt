// End-to-end tests for the 6 production examples.
//
// Loads each example, drives a few inputs, and asserts no cell
// ends up in an error state. This is the "beta test" that
// validates the engine handles real-world sheets.

import { describe, it, expect, vi } from 'vitest';
import { QuiltEngine, parseSheet } from '@superinstance/quilt-core';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Repo root derived from this file's location (packages/core/test/), so the
// suite works regardless of where the repo is checked out.
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

interface ExampleSpec {
  name: string;
  file: string;
  seeds?: Array<[string, unknown]>;
}

const EXAMPLES: ExampleSpec[] = [
  {
    name: 'weather-monitor',
    file: 'examples/weather-monitor/sheet.yaml',
  },
  {
    name: 'chat-router',
    file: 'examples/chat-router/sheet.yaml',
    seeds: [['input.message', 'How does photosynthesis work?']],
  },
  {
    name: 'ab-test-router',
    file: 'examples/ab-test-router/sheet.yaml',
  },
  {
    name: 'iot-dashboard',
    file: 'examples/iot-dashboard/sheet.yaml',
  },
  {
    name: 'rate-limiter',
    file: 'examples/rate-limiter/sheet.yaml',
    seeds: [['clock.now', 5000]],
  },
  {
    name: 'task-scheduler',
    file: 'examples/task-scheduler/sheet.yaml',
    seeds: [
      ['task.daily_summary.next_run_at', 100],
      ['task.backup.next_run_at', 50],
      ['clock.now', 1000],
    ],
  },
  {
    name: 'scrapyard-robot',
    file: 'examples/scrapyard-robot/sheet.yaml',
    seeds: [
      ['sensor.distance_ahead', 0.29],
      ['sensor.line_under', 0],
    ],
  },
];

describe('production examples', () => {
  for (const spec of EXAMPLES) {
    it(`${spec.name} loads and evaluates end-to-end`, async () => {
      const yamlPath = join(REPO, spec.file);
      const yaml = readFileSync(yamlPath, 'utf8');
      const sheet = parseSheet(yaml);
      const engine = new QuiltEngine(sheet.id);
      engine.loadSheet(sheet);

      for (const [id, value] of spec.seeds ?? []) {
        await engine.set(id, value);
      }

      const errors: string[] = [];
      for (const cell of engine.listCells()) {
        try {
          const v = await engine.get(cell.id);
          if (v.error) {
            errors.push(`${cell.id}: ${v.error.message}`);
          }
        } catch (e) {
          errors.push(`${cell.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      expect(errors, `cells in error state: ${errors.join('; ')}`).toEqual([]);
    });
  }
});

describe('the examples do what they say', () => {
  it('loads every one without a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const { name } of EXAMPLES) load(name);
      expect(warn.mock.calls).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  const load = (name: string): QuiltEngine => {
    const engine = new QuiltEngine(name);
    engine.loadSheet(parseSheet(readFileSync(join(REPO, 'examples', name, 'sheet.yaml'), 'utf8')));
    return engine;
  };
  const caller = (more: object = {}) => ({ timestamp: 0, ...more });

  it('rate-limiter: throttles an empty bucket and lets a refilled one through', async () => {
    const engine = load('rate-limiter');
    const decision = async () => (await engine.get('allow.decision_text')).data;
    expect(await decision()).toBe('allowed');
    await engine.set('bucket.tokens', 0);
    expect(await decision()).toBe('throttled');
    await engine.set('clock.now', 60_000);
    expect(await decision()).toBe('allowed');
  });

  it('ab-test-router: splits users about evenly, and keeps each one where they are', async () => {
    const engine = load('ab-test-router');
    const variant = async (row: string) => (await engine.get('variant.assignment', caller({ row }))).data;
    const [a, b] = await Promise.all(['config.variant_a', 'config.variant_b'].map(async (id) => (await engine.get(id)).data));
    let inB = 0;
    for (let i = 0; i < 1000; i++) {
      const got = await variant(`user-${i}`);
      expect([a, b]).toContainEqual(got);
      expect(await variant(`user-${i}`)).toEqual(got);
      if (got === b) inB++;
    }
    expect(Math.abs(inB - 500)).toBeLessThan(80);
  });

  it('iot-dashboard: the building is as bad as its worst room', async () => {
    const engine = load('iot-dashboard');
    for (const room of ['lobby', 'lab', 'server_room']) await engine.push(`thermometer.${room}`, 20);
    const overall = async () => (await engine.get('building.overall')).data;
    expect(await overall()).toBe('ok');
    await engine.push('thermometer.lab', 26);
    expect(await overall()).toBe('warning');
    await engine.push('thermometer.lobby', 31);
    expect(await overall()).toBe('critical');
    expect((await engine.get('building.rooms_with_problems')).data).toBe('lobby:hot,lab:warm');
    expect((await engine.get('log.lobby_hot')).data).toEqual({ changed: 'thermometer.lobby', value: 31 });
    expect((await engine.get('log.building_critical')).data).toEqual({ changed: 'thermometer.lobby', value: 31 });
  });

  it('chat-router: picks the model by tier, then by length', async () => {
    const engine = load('chat-router');
    const model = async (more?: object) => JSON.stringify((await engine.get('route.model', caller(more))).data);
    const premium = { identity: { id: 'ada', type: 'human', tags: ['premium'] } };
    expect(await model()).toContain('gpt-4o-mini');
    expect(await model(premium)).toContain('claude-opus-4');
    await engine.set('input.message', 'x'.repeat(600));
    expect(await model()).toMatch(/gpt-4o"/);
    expect(await model(premium)).toContain('claude-opus-4');
  });

  it('a router rule that names a cell is reported when the sheet is loaded', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const engine = new QuiltEngine('blind');
      engine.loadSheet({ id: 'blind', cells: [
        { id: 'row', kind: 'value', value: 1 },
        { id: 'level', kind: 'value', value: 1 },
        { id: 'sees', kind: 'router', rules: [{ when: 'caller.row == "level"', route: { value: 1 } }] },
        { id: 'blind', kind: 'router', rules: [{ when: 'level > 0', route: { value: 1 } }] },
      ] });
      expect(warn.mock.calls.map(([line]) => line)).toEqual([expect.stringContaining('router "blind" has a rule that names the cell "level"')]);
    } finally {
      warn.mockRestore();
    }
  });
});
