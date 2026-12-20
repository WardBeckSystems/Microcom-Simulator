/**
 * Tests the core of MicroCOM III without the app: CP437, the screen, the box lines, the input fields, the pick list,
 * the terminal front end and the browser keys.
 *
 * Why a separate file: these parts are tested alone.
 */
import { describe, expect, it } from 'vitest';
import { incomplete, parseInput, AnsiRenderer } from '../../src/mc3/ansi';
import { arms, glyph, merge } from '../../src/mc3/core/boxes';
import { CP437, decodeCodePage437, encodeCodePage437, toCodePage437, typedCodePage437 } from '../../src/mc3/core/cp437';
import { parseKeys } from '../../src/mc3/core/keys';
import { Runtime } from '../../src/mc3/core/runtime';
import { cells, fit, Screen } from '../../src/mc3/core/screen';
import { editField, form, pickList, openWindow } from '../../src/mc3/core/tcxl';
import { keyOf } from '../../src/mc3/webkeys';

describe('CP437', () => {
  it('maps the box, block and logo bytes', () => {
    expect(CP437[0xdb]).toBe('█');
    expect(CP437[0xdf]).toBe('▀');
    expect(CP437[0xdc]).toBe('▄');
    expect(CP437[0xc9]).toBe('╔');
    expect(CP437[0xb3]).toBe('│');
    expect(CP437[0x04]).toBe('♦');
    expect(CP437[0x41]).toBe('A');
  });
  it('round-trips all 256 bytes except the two blanks', () => {
    for (let index = 1; index < 255; index++) expect(toCodePage437(CP437[index])).toBe(index);
    expect(decodeCodePage437(encodeCodePage437('╒╦══╤ ░▒▓ Ç'))).toBe('╒╦══╤ ░▒▓ Ç');
    expect([...encodeCodePage437('€')]).toEqual([0x3f]);
  });
  it('maps typed characters the way the emulator keyboard sends them', () => {
    for (let index = 32; index < 255; index++) expect(typedCodePage437(CP437[index])).toBe(index);
    expect(typedCodePage437('\u00a0')).toBe(0xff);
    expect(typedCodePage437('☺')).toBeUndefined();
    expect(typedCodePage437('€')).toBeUndefined();
  });
});

describe('Screen', () => {
  it('prints, clips and restores', () => {
    const screen = new Screen();
    screen.put(0, 78, 0x1f, 'ABCD');
    expect(screen.rowText(0).slice(76)).toBe('  AB');
    expect(screen.attributeAt(0, 79)).toBe(0x1f);
    const saved = screen.save(0, 70, 1, 79);
    screen.fill(0, 0, 1, 79, 0x70, 'x');
    screen.restore(saved);
    expect(screen.rowText(0).slice(78)).toBe('AB');
    expect(screen.characterAt(0, 0)).toBe('x');
  });
  it('treats an emoji with modifiers as one cell', () => {
    expect(cells('a🎛️b')).toEqual(['a', '🎛️', 'b']);
    expect(fit('🎬 Ava', 4)).toBe('🎬 Av');
    const screen = new Screen();
    screen.put(1, 0, 7, '🎤X');
    expect(screen.characterAt(1, 0)).toBe('🎤');
    expect(screen.characterAt(1, 1)).toBe('X');
  });
});

describe('box lines', () => {
  it('joins lines into junction glyphs', () => {
    expect(merge('│', [0, 0, 1, 1])).toBe('┼');
    expect(merge('─', [1, 1, 0, 0])).toBe('┼');
    expect(merge('║', [0, 0, 1, 1])).toBe('╫');
    expect(merge('┌', [0, 0, 1, 0])).toBe('┬');
    expect(glyph([0, 2, 0, 2])).toBe('╔');
    expect(arms('╪')).toEqual([1, 1, 2, 2]);
  });
  it('wvline/whline join the window border like TCXL', () => {
    const runtime = new Runtime();
    const window = openWindow(runtime, 3, 2, 8, 20, 0, 0x30, 0x30, false);
    window.horizontalLine(2, 0, window.width, 0, 0x30);
    window.verticalLine(0, 5, window.height, 0, 0x30);
    const screen = runtime.screen;
    expect(screen.characterAt(3, 8)).toBe('┬');
    expect(screen.characterAt(6, 2)).toBe('├');
    expect(screen.characterAt(6, 20)).toBe('┤');
    expect(screen.characterAt(6, 8)).toBe('┼');
    expect(screen.characterAt(8, 8)).toBe('┴');
  });
  it('windows get a TCXL shadow (attribute 0x08, characters kept)', () => {
    const runtime = new Runtime();
    runtime.screen.put(5, 11, 0x70, 'Q');
    const window = openWindow(runtime, 2, 2, 4, 10, 0, 0x17, 0x17);
    expect(runtime.screen.attributeAt(3, 11)).toBe(0x08);
    expect(runtime.screen.attributeAt(5, 11)).toBe(0x08);
    expect(runtime.screen.characterAt(5, 11)).toBe('Q');
    window.close();
    expect(runtime.screen.attributeAt(5, 11)).toBe(0x70);
  });
});

/** Pushes a key script, then awaits the promise. Why: the TCXL (the text window library) tests type into a field or a list. */
const run = async <topBus>(runtime: Runtime, production: Promise<topBus>, script: string): Promise<topBus> => {
  for (const key of parseKeys(script)) runtime.push(key);
  return production;
};

describe('input fields (winpdef)', () => {
  it('first printable key clears the field; upper case; ENTER accepts', async () => {
    const runtime = new Runtime();
    const result = await run(runtime, editField(runtime, { row: 5, column: 10, width: 4, value: 'DIR', upper: true }, 0x1f), 'ab{ENTER}');
    expect(result).toEqual({ value: 'AB', key: '{ENTER}' });
    expect(runtime.screen.rowText(5).slice(10, 14)).toBe('AB  ');
  });
  it('an editing key first keeps the text; ESC restores', async () => {
    const runtime = new Runtime();
    expect(await run(runtime, editField(runtime, { row: 0, column: 0, width: 6, value: 'Mic 1' }, 0x1f), '{BKSP}2{ENTER}')).toEqual({ value: 'Mic 2', key: '{ENTER}' });
    expect(await run(runtime, editField(runtime, { row: 0, column: 0, width: 6, value: 'Mic 1' }, 0x1f), 'zz{ESC}')).toEqual({ value: 'Mic 1', key: '{ESC}' });
  });
  it('exit keys accept; validation refuses to leave', async () => {
    const runtime = new Runtime();
    const field = { row: 0, column: 0, width: 4, value: '', upper: true, validate: (typed: string) => typed === 'CAM1' || typed === '' };
    const result = await run(runtime, editField(runtime, field, 0x1f, key => key === '{TAB}'), 'xx{TAB}{CTRL-U}cam1{TAB}');
    expect(result).toEqual({ value: 'CAM1', key: '{TAB}' });
  });
  it('typing past the end beeps', async () => {
    let beeps = 0;
    const runtime = new Runtime({ beep: () => { beeps++; } });
    expect((await run(runtime, editField(runtime, { row: 0, column: 0, width: 2, value: '' }, 0x1f), 'abc{ENTER}')).value).toBe('ab');
    expect(beeps).toBe(1);
  });
  it('forms move with ENTER/TAB/UP and accept with F10', async () => {
    const runtime = new Runtime();
    const fields = [0, 1, 2].map(index => ({ row: index, column: 0, width: 5, value: `v${index}` }));
    const result = await run(runtime, form(runtime, fields, 0x20, 0x2f), 'a{ENTER}b{UP}c{F10}');
    expect(result.values).toEqual(['c', 'b', 'v2']);
    expect(result.key).toBe('{F10}');
  });
});

describe('pick list (wpickstr)', () => {
  it('lays out columns and moves by rows and letters', async () => {
    const runtime = new Runtime();
    const items = ['048', '096', '144', '192', '240'];
    expect(await run(runtime, pickList(runtime, 14, 51, 20, 56, 0, 0x1f, 0x17, 0x2f, items, 0), '{DOWN}{DOWN}{ENTER}')).toBe(2);
    expect(await run(runtime, pickList(runtime, 3, 10, 12, 70, 0, 0x1f, 0x17, 0x2f, ['Alpha', 'Bravo', 'Charlie', 'Delta'], 0), 'd{ENTER}')).toBe(3);
    expect(await run(runtime, pickList(runtime, 3, 10, 12, 70, 0, 0x1f, 0x17, 0x2f, ['A', 'B'], 1), '{ESC}')).toBe(-1);
  });
});

describe('terminal front end', () => {
  it('parses function keys, arrows, Alt and Ctrl', () => {
    expect(parseInput('\x1bOP\x1b[21~\x1b[17;2~\x1b[18;2~\x1b[A\x1b[6~\x1b[Z')).toEqual(
      ['{F1}', '{F10}', '{SF6}', '{SF7}', '{UP}', '{PGDN}', '{STAB}']);
    expect(parseInput('\x1b1\x1b0\x1bp\x1d')).toEqual(['{F1}', '{F10}', '{ALT-P}', '{QUIT}']);
    expect(parseInput('ab\r\t\x7f\x15🎤')).toEqual(['a', 'b', '{ENTER}', '{TAB}', '{BKSP}', '{CTRL-U}', '🎤']);
    expect(parseInput('\x1b')).toEqual(['{ESC}']);
    expect(incomplete('\x1b[1')).toBe(true);
    expect(incomplete('x')).toBe(false);
  });
  it('renders truecolor rows and only redraws changes', () => {
    const screen = new Screen();
    screen.put(0, 0, 0x1f, 'Hi');
    const renderer = new AnsiRenderer();
    const first = renderer.frame(screen);
    expect(first).toContain('\x1b[1;1H');
    expect(first).toContain('38;2;255;255;255;48;2;0;0;170m');
    expect(renderer.frame(screen)).toBe('');
    screen.put(3, 0, 0x07, 'x');
    const next = renderer.frame(screen);
    expect(next).toContain('\x1b[4;1H');
    expect(next).not.toContain('\x1b[1;1H');
  });
});

describe('browser keys', () => {
  const keyEvent = (overrides: Partial<KeyboardEvent>) => ({ key: '', code: '', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...overrides }) as KeyboardEvent;
  it('maps PC keys, Alt+digit F-keys and Ctrl-Enter', () => {
    expect(keyOf(keyEvent({ key: 'F7', shiftKey: true }))).toBe('{SF7}');
    expect(keyOf(keyEvent({ key: '1', code: 'Digit1', altKey: true }))).toBe('{F1}');
    expect(keyOf(keyEvent({ key: '0', code: 'Digit0', altKey: true }))).toBe('{F10}');
    expect(keyOf(keyEvent({ key: 'p', code: 'KeyP', altKey: true }))).toBe('{ALT-P}');
    expect(keyOf(keyEvent({ key: 'Enter', ctrlKey: true }))).toBe('{CENTER}');
    expect(keyOf(keyEvent({ key: 'Tab', shiftKey: true }))).toBe('{STAB}');
    expect(keyOf(keyEvent({ key: 'q' }))).toBe('q');
    expect(keyOf(keyEvent({ key: 'c', ctrlKey: true }))).toBe(null);
  });
});

describe('EngineClient', () => {
  it('applies a cfgdelta to one production (Microcom-Simulator#1)', async () => {
    const { EngineClient } = await import('../../src/mc3/core/engine');
    const client = new EngineClient('ws://x', () => { throw new Error('no socket'); });
    const port = (globalPort: number, mn = '') => [globalPort, 'panel', `P${globalPort}`, mn, '', '1', 1];
    client.handle({ t: 'snapshot', state: { profile: { slice: 2, facilities: 2 }, ports: [1, 2, 3, 4].map(globalPort => port(globalPort)),
      extKeys: { 1: [], 3: [] }, panelModels: { 3: 'M7864' }, facilities: [{ configured: true }, { configured: false }] } });
    const seen: string[] = [];
    client.on(window => seen.push(window));
    client.handle({ t: 'cfgdelta', facility: 1, ports: [port(3, 'NEW'), port(4)], fac: { configured: true },
      extKeys: { 4: [] }, panelModels: {} });
    expect(seen).toEqual(['snapshot']);
    expect(client.port(3)?.[3]).toBe('NEW');
    expect(Object.keys(client.extendedKeys)).toEqual(['1', '4']);
    expect(client.panelModels).toEqual({});
    expect(client.configured).toEqual([true, true]);
  });

  it('asks for the people of a production when the snapshot left them out (Microcom-Simulator#1)', async () => {
    const { EngineClient } = await import('../../src/mc3/core/engine');
    const sent: Record<string, unknown>[] = [];
    const workspace = { readyState: 1, send: (data: string) => sent.push(JSON.parse(data)), close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
    const client = new EngineClient('ws://x', () => workspace);
    client.connect();
    client.handle({ t: 'snapshot', state: { profile: { slice: 2, facilities: 2 }, ports: [], meta: {}, metaOnDemand: true } });
    const configuration = client.getConfiguration(1);
    client.handle({ t: 'metas', facility: 1, meta: { 3: { name: 'Pat' } } });
    client.handle({ t: 'cfg', facility: 1, cfg: { size: 2 } });
    await configuration;
    void client.getConfiguration(1).catch(() => undefined);
    expect(sent.map(sentMessage => sentMessage.t)).toEqual(['getmeta', 'getcfg', 'getcfg']);
    expect(client.meta['3']).toEqual({ name: 'Pat' });
    client.close();
  });
});
