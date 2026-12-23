/**
 * The profile: how the matrix is cut into virtual productions (facilities). The port of mcommatrix/profile.py; the
 * Rust copy is rust/src/profile.rs.
 *
 * - The default is the venues' matrix: 150 productions of 64 ports. Production n is venue n (venues.ts).
 * - CLASSIC_PROFILE is the matrix of MicroCOM II: 2048 ports.
 *
 * Why a separate file: the port numbers and names are one job. The engine, the routing and the demo use them.
 */

/** One section of a production: port kind, number of ports, label. */
export interface Section { kind: string; count: number; label: string }
/** The settings of a profile, as JSON (JavaScript Object Notation). Why: a page can give its own profile. */
export interface ProfileRaw {
  name: string; facilityPrefix: string; ports: number; slice: number; sections: Section[];
  mcomSize: number; tcpBase: number; httpPort: number;
  /** True: the productions are the venues (venues.ts). False: the productions are the classic demo's PROD01 … */
  venues?: boolean;
}

/** The profile of MicroCOM II: 2048 ports in 32 productions. Why: the classic demo and the parity traces use it. */
export const CLASSIC_PROFILE: ProfileRaw = {
  name: 'WBS virtual MicroCOM II',
  facilityPrefix: 'PROD',
  ports: 2048,
  slice: 64,
  sections: [
    { kind: 'panel', count: 24, label: 'PNL' },
    { kind: 'ifb', count: 8, label: 'IFB' },
    { kind: 'remote', count: 16, label: 'RMT' },
    { kind: 'util', count: 16, label: 'UTL' },
  ],
  mcomSize: 96,
  tcpBase: 7000,
  httpPort: 8048,
  venues: false,
};

/** The number of productions in the venues' matrix. Why: the user asked for 150 places. */
export const VENUE_PRODUCTIONS = 150;
/** The default profile: the venues' matrix. */
export const DEFAULT_PROFILE: ProfileRaw = {
  ...CLASSIC_PROFILE, name: 'WBS virtual MicroCOM II venues', ports: VENUE_PRODUCTIONS * 64, venues: true,
};

/** One port: global id, production, local bus number, kind and label. */
export interface Port { globalPortId: number; facility: number; local: number; kind: string; label: string }

/** The shape of the matrix and the list of all its ports. Why: all the engine's port numbers come from it. */
export class Profile {
  readonly raw: ProfileRaw;
  readonly ports: number;
  readonly slice: number;
  readonly facilities: number;
  readonly tcpBase: number;
  readonly httpPort: number;
  readonly mcomSize: number;
  readonly prefix: string;
  readonly venues: boolean;
  readonly portList: Port[] = [];

  /** Makes the profile from `raw` over the default, and its port list. Throws when the sections do not fit the slice. */
  constructor(raw: Partial<ProfileRaw> = {}) {
    const settings = this.raw = { ...DEFAULT_PROFILE, ...raw };
    this.ports = settings.ports;
    this.slice = settings.slice;
    this.facilities = Math.floor(this.ports / this.slice);
    this.tcpBase = settings.tcpBase;
    this.httpPort = settings.httpPort;
    this.mcomSize = settings.mcomSize;
    this.prefix = settings.facilityPrefix ?? 'PROD';
    this.venues = !!settings.venues;
    const used = settings.sections.reduce((total, section) => total + section.count, 0);
    if (used > this.slice) throw new Error(`profile sections use ${used} ports but slice is ${this.slice}`);
    const kinds: [string, string][] = [];
    for (const section of settings.sections) for (let index = 0; index < section.count; index++) kinds.push([section.kind, `${section.label}${pad2(index + 1)}`]);
    for (let index = 0; index < this.slice - used; index++) kinds.push(['spare', `SPR${pad2(index + 1)}`]);
    for (let facility = 0; facility < this.facilities; facility++) {
      kinds.forEach(([kind, label], index) => {
        const local = index + 1;
        this.portList.push({ globalPortId: facility * this.slice + local, facility: facility, local, kind, label: `${this.facilityName(facility)} ${label}` });
      });
    }
  }

  /** Gives the name of production `facility` (0-based), for example `PROD01`. */
  facilityName(facility: number): string { return `${this.prefix}${pad2(facility + 1)}`; }

  /** Gives the port with global id `port`. Throws when it is out of range. */
  port(globalPortId: number): Port {
    if (!(globalPortId >= 1 && globalPortId <= this.ports)) throw new Error(`port ${globalPortId} out of range 1..${this.ports}`);
    return this.portList[globalPortId - 1];
  }

  /** Gives the global port of a MicroCOM bus number in a production (null outside the slice). */
  globalPortId(facility: number, local: number): number | null {
    if (local >= 1 && local <= this.slice && facility >= 0 && facility < this.facilities) return facility * this.slice + local;
    return null;
  }

  /** Gives the profile as JSON for the hello message. Why: the clients size their screens from it. */
  describe() {
    return { name: this.raw.name, facilityPrefix: this.prefix, ports: this.ports, slice: this.slice,
      facilities: this.facilities, sections: this.raw.sections, mcomSize: this.mcomSize, tcpBase: this.tcpBase,
      ...(this.venues ? { venues: true } : {}) };
  }
}

/** Gives a number with 2 digits. */
export const pad2 = (value: number) => String(value).padStart(2, '0');
/** Gives a number with 3 digits. */
export const pad3 = (value: number) => String(value).padStart(3, '0');
