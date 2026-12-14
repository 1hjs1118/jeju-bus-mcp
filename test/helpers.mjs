import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBus } from '../docs/lib/jeju-bus.mjs';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const dataDir = path.join(root, 'docs/data');
export const fsLoader = async (name) => JSON.parse(fs.readFileSync(path.join(dataDir, name + '.json'), 'utf8'));
export const makeBus = () => createBus({ loader: fsLoader });
