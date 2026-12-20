/**
 * The access rules: who can do what (the port of mcommatrix/access.py).
 *
 * - Each client in this browser is the local operator, as loopback is for the Python server.
 * - A link with a panel token (?k=) can operate only that panel.
 * - A token is an HMAC (Hash-based Message Authentication Code) of the port number, with a secret of this installation in the engine's storage.
 *
 * Why a separate file: access is one job. `host.ts` makes the tokens and checks each request.
 */

/** The role of a client: the operator (admin), or one panel (global port id). */
export interface Role { admin: boolean; globalPortId: number | null }
/** The operator role. Why: each client in this browser is the operator by default. */
export const ADMIN: Role = { admin: true, globalPortId: null };
/** Gives true when role `r` can operate port `gid`. Why: a panel link can operate only its panel. */
export const mayOperate = (role: Role, globalPortId: number) => role.admin || role.globalPortId === globalPortId;

/** Gives base64url without padding. Why: the tokens go into URLs. */
const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The tokens of this installation. Why: the host gives panel links and reads the role of each client. */
export class Access {
  private byToken = new Map<string, number>();
  private tokens: string[] = [];
  private adminTokenText = '';

  /** Makes the tokens for `ports` panels and the admin from `secret`. Why: the host makes them once at start. */
  static async create(secret: Uint8Array, ports: number): Promise<Access> {
    const access = new Access();
    const key = await crypto.subtle.importKey('raw', secret as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = async (message: string) => base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))).subarray(0, 12));
    access.adminTokenText = await mac('admin');
    access.tokens = await Promise.all(Array.from({ length: ports }, (_, panelIndex) => mac(`panel:${panelIndex + 1}`)));
    access.tokens.forEach((token, panelIndex) => access.byToken.set(token, panelIndex + 1));
    return access;
  }

  /** Gives the token of panel `gid`. Why: the matrix page makes panel links with it. */
  panelToken(globalPortId: number): string { return this.tokens[globalPortId - 1]; }
  /** Gives the admin token. */
  adminToken(): string { return this.adminTokenText; }

  /** Gives the role of a token. This browser is the local operator; a valid panel token limits the role to that panel. */
  role(token: string | null): Role {
    if (token) {
      if (token === this.adminTokenText) return ADMIN;
      const globalPortId = this.byToken.get(token);
      if (globalPortId) return { admin: false, globalPortId: globalPortId };
    }
    return ADMIN;
  }
}

/** Makes a new random secret of 32 bytes. Why: a new installation needs its own secret. */
export function newSecret(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}
