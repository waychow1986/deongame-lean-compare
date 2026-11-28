import { cpSync } from 'node:fs';

cpSync('server/migrations', 'dist/server/migrations', { recursive: true });
