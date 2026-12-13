// Registers an ESM loader hook so test files can import main-process services
// that have top-level `import ... from 'electron'` without modifying production code.
import { register } from 'node:module';

register('./electron-loader.mjs', import.meta.url);
