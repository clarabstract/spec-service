#!/usr/bin/env node
// A wake command for a contract's review server that gets a question
// answered by Claude Code, headless: the review viewer's, with
// spec-component's adapter when the server names none. Options are the
// viewer's (review-viewer's wake-claude-code.mjs).
//
//   node review-server.mjs <package folder> --wake-command "node <skill>/scripts/wake-claude-code.mjs"

import { pathToFileURL } from 'node:url';
import { main } from 'review-viewer/wake-claude-code.mjs';
import adapter from './review-adapter.mjs';

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2), { adapter }).then((code) => { process.exitCode = code; });
}
