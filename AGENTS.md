# figma-make-app

React + Vite + Tailwind CSS project running inside Figma Make.

## Development Server

Figma Make starts the Vite development server on `$PORT` (default 8443). For a local checkout, run `pnpm dev` from the repository root.

- Preview URL: The user can access the running app through the preview panel
- Hot reload: Changes to source files are reflected immediately

## Project Structure

This is the canonical project structure. Start with task-relevant files below. Only follow imports or inspect other files when required, when a documented path is missing, or when the repository contradicts this guide.

- `frontend/src/main.tsx` - React entrypoint; imports `frontend/src/index.css` and mounts `frontend/src/App.tsx` into the `#root` element
- `frontend/src/App.tsx` - Primary application component and the usual starting point for UI work
- `frontend/src/index.css` - Global CSS entrypoint and Tailwind CSS v4 import
- `frontend/index.html` - Vite HTML shell containing the `#root` element and loading `frontend/src/main.tsx`
- `frontend/preview-server/` - Local preview endpoints mounted by Vite
- `backend/` - Production service boundary and implementation references
- `mobile/android/` and `mobile/ios/` - Capacitor Android and iOS hosts, including offline, sign-in, push, capture, export, audio and store integrations
- `mobile/verify_pair.py` - paired local checks. Develop both hosts alongside shared features. On the Mac run `mobile/mac-play run python3 -B mobile/verify_pair.py` and check affected user journeys in both simulators. Record device and live service gaps separately in [the mobile checklist](docs/ios-android-parity.md).
- `package.json` - Project dependencies and the Vite build, development, preview, and formatting scripts
- `vite.config.ts` - Vite configuration with React, Tailwind CSS v4, and Figma Make plugins plus the `@` alias for `frontend/src`
- `.mise.toml` - Toolchain versions for Node.js and pnpm

## Dependencies

- Runtime: React 19 and React DOM 19
- Styling: Tailwind CSS v4 with the `@tailwindcss/vite` plugin
- Build tooling: Vite 8, TypeScript 5.7, and `@vitejs/plugin-react`
- Formatting: oxfmt

## Backend integration and the approved frontend

- The user-approved frontend in the initial commit `53d5293` is the presentation and interaction baseline. Backend integration must preserve its layout, colors, typography, product copy, navigation destinations, and sequence of user decisions.
- Connect the existing controls to real services. Adapt backend contracts to the established flow; do not replace pages with smaller integration screens, hide original sections, move fields to different steps, or rewrite emotional product copy to describe database operations.
- Keep verified session ownership, authorization, concurrency, idempotency, and error handling. A pending service must use the existing feedback mechanism and retain user input; it must never create demo messages, AI replies, balances, gifts, or successful saves for a real account.
- Product design changes require an explicit user request. Development notes, test controls, and internal API terminology belong outside the product interface.
- Review each design through several affected users' actual tasks. Include a first-time or returning user and a relevant constraint such as a narrow screen, reduced motion, denied permission, an interrupted connection, or a different staff role. Walk the paths on the built interface, check what users understand, what survives interruption, and how they can recover. Record the evidence and any untested assumptions. Keep simulated walkthroughs distinct from human feedback and real device results. See [the experience checks](docs/experience-stages.md).

## Styling conventions

This project uses **Tailwind CSS v4** through the `@tailwindcss/vite` plugin configured in `vite.config.ts`. `frontend/src/index.css` imports Tailwind with `@import 'tailwindcss';`. Use Tailwind utility classes directly in JSX and put global CSS or Tailwind v4 theme customization in `frontend/src/index.css`. This scaffold does not need a Tailwind config file or PostCSS config.

`frontend/src/main.tsx` imports `frontend/src/index.css`, so global font wiring belongs in `frontend/src/index.css`. Keep CSS `@import` statements first, then add any `@font-face` rules and font-family defaults there.
