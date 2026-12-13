/**
 * The array editors of Define System (spec 03): IFB/PGM Sound, Camera Array, Call Array, Relay Control and
 * Electronic Pegboard.
 *
 * Why a separate file: app.ts imports the five editors from one place. Each editor is in its own file.
 */
export { ifbEditor } from './ifb';
export { cameraArray } from './camera';
export { callArray } from './call';
export { relayEditor } from './relay';
export { epcEditor } from './epc';
