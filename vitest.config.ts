import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __BUILD_SHA__: JSON.stringify('testsha'),
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
