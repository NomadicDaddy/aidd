import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// React 19 with the React Compiler, wired the way aidd's own frontend wires it. The compiler owns
// memoization, which frontend/eslint.config.js enforces.
export default defineConfig({
	plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
});
