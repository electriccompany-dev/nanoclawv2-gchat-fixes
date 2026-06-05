/**
 * Google Chat channel adapter (v2) — uses Chat SDK bridge.
 * Self-registers on import.
 */
import path from 'path';

import { createGoogleChatAdapter } from '@chat-adapter/gchat';

import { DATA_DIR } from '../config.js';
import { readEnvFile } from '../env.js';
import { registerSharedFilesDir } from '../webhook-server.js';
import { createChatSdkBridge } from './chat-sdk-bridge.js';
import { registerChannelAdapter } from './channel-registry.js';

const SHARED_FILES_DIR = path.join(DATA_DIR, 'shared-files');
const SHARED_FILES_URL = process.env.GCHAT_FILES_URL || 'https://your-tunnel-url/files';

registerSharedFilesDir(SHARED_FILES_DIR);

registerChannelAdapter('gchat', {
  factory: () => {
    const env = readEnvFile(['GCHAT_CREDENTIALS']);
    if (!env.GCHAT_CREDENTIALS) return null;
    const gchatAdapter = createGoogleChatAdapter({
      credentials: JSON.parse(env.GCHAT_CREDENTIALS),
      impersonateUser: process.env.GCHAT_IMPERSONATE_USER,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      fileServeDir: SHARED_FILES_DIR,
      fileServeUrl: SHARED_FILES_URL,
    } as any);
    return createChatSdkBridge({ adapter: gchatAdapter, concurrency: 'concurrent', supportsThreads: true });
  },
});
