#!/usr/bin/env node
// MicroCOM III Assignment Software in a Linux terminal.
// Runs the TypeScript core directly with Node 24's built-in type stripping (no build step, no
// dependencies): a resolve hook maps the extensionless imports used by Vite to the .ts files.
//
//   node bin/mc3.mjs [--url ws://127.0.0.1:8048/ws] [--prod 30] [--print-dir FOLDER]
//   Control-] quits at any time. Alternate-1 … Alternate-0 give F1 … F10 if the terminal grabs function keys.
import { registerHooks } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const commandArguments = process.argv.slice(2);
const option = (name, fallback) => {
  const index = commandArguments.indexOf(name);
  return index >= 0 && index + 1 < commandArguments.length ? commandArguments[index + 1] : fallback;
};
if (commandArguments.includes('-h') || commandArguments.includes('--help')) {
  console.log('usage: mc3 [--url ws://127.0.0.1:8048/ws] [--prod N] [--print-dir DIR]');
  process.exit(0);
}
const url = option('--url', process.env.MC3_URL ?? 'ws://127.0.0.1:8048/ws');
const production = Number(option('--prod', process.env.MC3_PROD ?? '1')) - 1;
const printFolder = resolve(option('--print-dir', process.cwd()));

const { App } = await import('../src/mc3/core/app.ts');
const { AnsiRenderer, parseInput, incomplete, QUIT } = await import('../src/mc3/ansi.ts');

const out = process.stdout;
const input = process.stdin;
const renderer = new AnsiRenderer();
let done = false;

const app = new App({
  url,
  factory: address => new WebSocket(address),
  server: url.replace(/^wss?:\/\//, '').replace(/\/ws$/, ''),
  production: Number.isFinite(production) ? production : 0,
  host: {
    beep: () => out.write('\x07'),
    print: (name, text) => {
      const path = join(printFolder, name);
      writeFileSync(path, text, 'latin1');
      return path;
    },
    quit: () => finish(0),
  },
});

function draw() {
  const frame = renderer.frame(app.runtime.screen);
  if (frame) out.write(frame);
}

function finish(code) {
  if (done) return;
  done = true;
  app.runtime.stop();
  out.write('\x1b[0m\x1b[0 q\x1b[?7h\x1b[?25h\x1b[2J\x1b[H\x1b[?1049l');
  if (input.isTTY) input.setRawMode(false);
  input.pause();
  if (code === 0) console.log('MicroCOM III terminated.');
  process.exit(code);
}

if (out.columns && (out.columns < 80 || out.rows < 25)) {
  console.error(`MicroCOM III needs an 80x25 terminal (this one is ${out.columns}x${out.rows}).`);
}
out.write('\x1b[?1049h\x1b[?7l\x1b[?25l\x1b[2J');
if (input.isTTY) input.setRawMode(true);
input.setEncoding('utf8');
let pending = '';
let timer = null;
const flush = () => {
  timer = null;
  const keys = parseInput(pending);
  pending = '';
  for (const key of keys) {
    if (key === QUIT) { finish(0); return; }
    app.runtime.push(key);
  }
};
input.on('data', data => {
  pending += data;
  if (timer) clearTimeout(timer);
  if (incomplete(pending)) timer = setTimeout(flush, 40);
  else flush();
});
input.on('end', () => finish(0));
out.on('resize', () => { renderer.invalidate(); out.write('\x1b[2J'); draw(); });
process.on('SIGTERM', () => finish(0));
process.on('SIGHUP', () => finish(0));

app.runtime.screen.onChange(draw);
app.runtime.start();
draw();
app.run().then(() => finish(0), error => {
  out.write('\x1b[0m\x1b[?1049l');
  console.error(error);
  finish(1);
});
