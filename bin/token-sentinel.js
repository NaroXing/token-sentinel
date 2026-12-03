#!/usr/bin/env node
import { HELP, runDemo, runInit, runReport, runStart, runStats } from '../src/cli.js';

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const [key, inline] = token.slice(2).split('=');
      if (inline !== undefined) {
        flags[key] = inline;
      } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[i + 1];
        i += 1;
      } else {
        flags[key] = true;
      }
    } else if (token.startsWith('-') && token.length > 1) {
      flags[token.slice(1)] = true;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

const { flags, positional } = parseArgs(process.argv.slice(2));
const command = positional[0] || (flags.help || flags.h ? 'help' : 'start');

const commands = {
  start: () => runStart(flags),
  report: () => runReport(flags),
  stats: () => runStats(flags),
  demo: () => runDemo(flags),
  init: () => runInit(flags),
  help: async () => console.log(HELP),
  version: async () => console.log('0.1.0'),
};

const handler = commands[command] ?? commands.help;

Promise.resolve(handler()).catch((error) => {
  console.error(`\n出错了：${error?.message || error}`);
  if (flags.verbose) console.error(error);
  process.exitCode = 1;
});
