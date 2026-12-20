/**
 * The "PC" that the app runs on: the screen, a key queue with TCXL (the text window library of MicroCOM) getxch behaviour, timers, the speaker and the
 * printer. Each key wait handles the global hot keys (F1 help, Alt-V and others).
 *
 * Why a separate file: the front ends give keys and a host to it, and the screens wait for keys through it. The
 * tests run it with a short time scale.
 */
import type { Key } from './keys';
import { Screen } from './screen';

/**
 * The services that a front end gives: beep, print and quit. Why: the browser and the terminal do these in different
 * ways.
 */
export interface Host {
  /** Makes the PC speaker beep (5000,2): about 239 hertz for 110 milliseconds. */
  beep?(): void;
  /** Sends a printout or an exported text. Gives where it went (a file name). The user sees it. */
  print?(name: string, text: string): string | Promise<string>;
  /** Is called when the program quits. */
  quit?(): void;
}

/** A global hot key handler. Why: `onKey` keeps one for each key. */
type HotKey = (key: Key) => Promise<void>;

/**
 * The screen, the key queue, the hot keys and the timers of one session.
 *
 * Why: TCXL programs wait for keys in many places. Each wait must handle the hot keys, and the tests must control
 * the time.
 */
export class Runtime {
  readonly screen = new Screen();
  host: Host;
  /** Is called about once each second while the app waits for a key (the clock of the main menu). */
  idle: (() => void) | null = null;
  /** The current help category (TCXL whelpcat). */
  helpCategory = 1;
  private queue: Key[] = [];
  private waiters: ((key: Key | null) => void)[] = [];
  private hot = new Map<Key, HotKey>();
  private inHotKey = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The clock source. The tests set a fixed time. */
  now: () => Date = () => new Date();
  /** The multiplier of the sleeps and the key-wait timeouts. The tests use a small value. */
  timeScale = 1;
  /** True while the program waits for a key with no timeout. The tests use it to know that the program waits. */
  blocked = false;

  /** Keeps the host. Why: the front end can replace it later. */
  constructor(host: Host = {}) {
    this.host = host;
  }

  /** Starts the 1 seconds idle tick. Why: the front ends call it; the tests do not, so that no timer runs. */
  start() {
    if (!this.timer) this.timer = setInterval(() => this.idle?.(), 1000);
  }

  /**
   * Stops the idle tick and ends each key wait. Why: a closed front end must end the program (getKey throws Quit).
   */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  /** Gives a key from the front end. The queue keeps at most 64 keys. Why: the front ends call it for each key. */
  push(key: Key) {
    const waiter = this.waiters.shift();
    if (waiter) waiter(key);
    else if (this.queue.length < 64) this.queue.push(key);
  }

  /** Sets or removes a global hot key (TCXL setonkey, help key). Why: F1, Alt-V and Alt-P work in each key wait. */
  onKey(key: Key, handler: HotKey | null) {
    if (handler) this.hot.set(key, handler);
    else this.hot.delete(key);
  }

  /**
   * Gives the next key: at once from the queue, or after a wait (`waitMilliseconds` < 0: no timeout; 0: no wait). Why: all key waits
   * use it.
   */
  private raw(waitMilliseconds: number): Promise<Key | null> {
    const key = this.queue.shift();
    if (key !== undefined) return Promise.resolve(key);
    if (waitMilliseconds === 0) return Promise.resolve(null);
    if (waitMilliseconds > 0) waitMilliseconds = Math.max(1, Math.round(waitMilliseconds * this.timeScale));
    return new Promise(resolve => {
      let done = false;
      if (waitMilliseconds < 0) this.blocked = true;
      const waiter = (key: Key | null) => { if (!done) { done = true; if (waitMilliseconds < 0) this.blocked = false; resolve(key); } };
      this.waiters.push(waiter);
      if (waitMilliseconds > 0) {
        setTimeout(() => {
          if (done) return;
          done = true;
          const waiterIndex = this.waiters.indexOf(waiter);
          if (waiterIndex >= 0) this.waiters.splice(waiterIndex, 1);
          resolve(null);
        }, waitMilliseconds);
      }
    });
  }

  /**
   * Waits for a key with no timeout. It handles the hot keys and does not give them. Why: the screens read keys with
   * it.
   */
  async getKey(): Promise<Key> {
    for (;;) {
      const key = await this.raw(-1);
      if (key === null) throw new Quit();
      if (await this.dispatchHot(key)) continue;
      return key;
    }
  }

  /**
   * Waits at most `waitMilliseconds` for a key, as TCXL waitkeyt does. Gives null on a timeout. A key pressed during the wait is used.
   *
   * Why: message boxes wait a short time. Unlike TCXL, the type-ahead is not removed: it ends the wait at once and
   * stays in the queue, so that scripted key sequences are not lost.
   */
  async waitKey(waitMilliseconds: number): Promise<Key | null> {
    if (this.queue.length) return null;
    return this.raw(waitMilliseconds);
  }

  /** Removes the type-ahead. Why: a print confirm must not take an old key. */
  flush() { this.queue.length = 0; }

  /** True when a key waits (kbhit). Why: long loops stop when the user presses a key. */
  get keyReady(): boolean { return this.queue.length > 0; }

  /**
   * Runs the hot key handler of a key. Gives false when there is none, or when a hot key already runs. Why: a hot
   * key must not start inside itself.
   */
  private async dispatchHot(key: Key): Promise<boolean> {
    const handler = this.hot.get(key);
    if (!handler || this.inHotKey) return false;
    this.inHotKey = true;
    try { await handler(key); } finally { this.inHotKey = false; }
    return true;
  }

  /** Waits `milliseconds` (times `timeScale`). Why: the screens pause, and the tests make the pauses short. */
  sleep(milliseconds: number): Promise<void> {
    return new Promise(wake => setTimeout(wake, milliseconds * this.timeScale));
  }

  /** Makes the host beep. Why: TCXL beeps on a wrong key. */
  beep() { this.host.beep?.(); }
}

/**
 * The error that getKey() throws when the runtime stops (the front end closed). Why: it ends the program from each
 * key wait.
 */
export class Quit extends Error {
  /** Makes the error with the message 'quit'. Why: a fixed message. */
  constructor() { super('quit'); }
}
