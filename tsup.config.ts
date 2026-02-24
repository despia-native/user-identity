import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: true,
  clean: true,
  // Do not bundle despia-native: app provides it. Prevents duplicate React instance.
  external: ['despia-native', 'react', 'react-dom'],
});
