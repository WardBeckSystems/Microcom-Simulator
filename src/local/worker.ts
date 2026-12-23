/**
 * The entry of the SharedWorker: ONE engine for each page of this site in this browser (matrix, panels,
 * MicroCOM III, the MCOM.EXE emulator).
 *
 * Why a separate file: the browser loads a SharedWorker from its own script. With one engine, the panel tabs hear
 * each other. `socket.ts` starts this worker.
 */
import { servePorts, startHost } from './serve';

const attach = servePorts(startHost());
const scope = self as unknown as { onconnect: ((event: MessageEvent) => void) | null; onmessage: ((event: MessageEvent) => void) | null };
scope.onconnect = event => attach(event.ports[0]);
