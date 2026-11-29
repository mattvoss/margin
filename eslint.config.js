import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', '.output', 'src/routeTree.gen.ts']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: ['src/routes/**/*.{ts,tsx}'],
    rules: {
      // TanStack route modules export Route objects, not components.
      'react-refresh/only-export-components': 'off',
    },
  },
  {
    files: [
      'src/components/CharacterDialog.tsx',
      'src/components/FileSidebar.tsx',
    ],
    rules: {
      // These effects synchronize local editing drafts with external store
      // state; converting them to derived values would overwrite user edits.
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  {
    files: [
      'src/components/ui/badge.tsx',
      'src/components/ui/button.tsx',
      'src/components/ui/tabs.tsx',
    ],
    rules: {
      // These shadcn-style modules intentionally export their cva definitions
      // alongside components for consumers that compose their class variants.
      'react-refresh/only-export-components': 'off',
    },
  },
  {
    files: [
      'src/server/images.server.ts',
      'src/server/settings.server.ts',
      'src/server/storage.server.ts',
    ],
    rules: {
      // These adapters translate errors from external providers and filesystem
      // APIs into stable user-facing messages; the original error is already
      // included by errMsg/errorMessage where useful.
      'preserve-caught-error': 'off',
      'no-useless-assignment': 'off',
      'no-useless-escape': 'off',
    },
  },
])
