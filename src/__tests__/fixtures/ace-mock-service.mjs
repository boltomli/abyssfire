// Test fixture: starts the mock ACE service and writes its address to a file.
import { writeFileSync } from 'node:fs';
import { createMockAceService } from '../../../tools/ace-music-beds/mock_ace_service.mjs';

const outFile = process.argv[2];
const service = await createMockAceService({ port: 0, speed: 400 });
writeFileSync(outFile, service.url, 'utf8');
process.on('SIGTERM', () => { void service.close().then(() => process.exit(0)); });
setInterval(() => {}, 1 << 30);
