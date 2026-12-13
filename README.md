# SurStor website

The website lives directly in this repository's root.

## Current Memory installation

Use `ghcr.io/surstor/surstor-memory:0.2.0-alpha.3-mcp.1`, matching the
[Official MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.SurStor%2Fsurstor-memory)
and the Memory repository installation recipes. This is a packaging revision
of the alpha.3 application, with no application behavior change.
Update the installation panel and this note together when changing versions.

## Website versions

- `/` opens the dashboard homepage. `/dashboard` shows sample usage.
- `/sign-in` and `/sign-up` lead to `/dashboard/personal` for a user's Supabase workspace.
- `/local-memory` shows the local-memory website and model-comparison demo.
- `/enterprise`: original enterprise website.

Configure the host to serve `index.html` for application routes such as
`/local-memory` so direct links and browser refreshes work.

## Run locally

Run `npm ci`, then `npm run dev` from the repository root.

## Build and hosting

- Root directory: repository root (`.`), not `app`.
- Build command: `npm run build`.
- Publish directory: `dist`.
- Local production preview: `npm run preview`.

Enterprise color studies are available at `/enterprise?palette=forest`,
`/enterprise?palette=midnight`, or `/enterprise?palette=plum`. The public homepage
uses the green theme.

## Softa Hosting

The [version 2 contract](softa-hosting.yaml) builds this repository for **SurStor_Dashboard**.
One stateless Node service serves the Vite build, direct links and all four API handlers.
The website still uses Supabase for sign-in and persistent usage data. No Vault code,
local database or separate worker is required. The installation instructions use the
current site's address so a preview can report to its own API.

Read the [deployment checklist](docs/softa-deployment.md) and the
[original Softa project guide](docs/SOFTA_HOSTING.md) before releasing. The organization
must check the contract in the panel before pushing to `main`.

## Template reference

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```
