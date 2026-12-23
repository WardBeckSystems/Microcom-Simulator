/**
 * Tests the panel URLs (source/panel/route.ts).
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import { panelPath, resolvePanel } from '../../src/panel/route';
import type { Port } from '../../src/matrix/types';

/** Makes a port. Why: the routes look ports up by label and mnemonic. */
const port = (globalPortId: number, label: string, mnemonic: string): Port => ({
  gid: globalPortId, label, mnemonic, kind: 'panel', overlay: '', termType: '1', hasKeys: true,
  facility: Math.floor((globalPortId - 1) / 64), local: (globalPortId - 1) % 64 + 1,
});
/** The test ports, in two facilities. Why: the routes must find ports in each facility. */
const ports = [port(1, 'F01 PNL01', 'DIR '), port(2, 'F01 PNL02', 'PRD '), port(1985, 'F32 PNL01', 'DIR ')];

describe('panel URLs', () => {
  it('builds readable paths', () => expect(panelPath(ports[2])).toBe('/panel/F32/PNL01'));

  it('resolves label, mnemonic, bus number and gid forms', () => {
    expect(resolvePanel('/panel/F01/PNL02', ports)).toEqual({ kind: 'panel', globalPortId: 2 });
    expect(resolvePanel('/panel/f32/dir', ports)).toEqual({ kind: 'panel', globalPortId: 1985 });
    expect(resolvePanel('/panel/32/1', ports)).toEqual({ kind: 'panel', globalPortId: 1985 });
    expect(resolvePanel('/panel/1985', ports)).toEqual({ kind: 'panel', globalPortId: 1985 });
  });

  it('routes the index and reports unknown panels', () => {
    expect(resolvePanel('/panels', ports)).toEqual({ kind: 'index' });
    expect(resolvePanel('/panel/', ports)).toEqual({ kind: 'index' });
    expect(resolvePanel('/panel/F09/NOPE', ports).kind).toBe('unknown');
    expect(resolvePanel('/panel/9999', ports).kind).toBe('unknown');
  });
});
