# Chronicle agent guide

- The app is in `chronicle-cloud/` (React 19, TypeScript, Vite, Supabase, Cloudflare Pages). Run its
  commands from that folder; see `chronicle-cloud/README.md`.
- Checks: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`. Database tests
  (`npm run test:db`) and browser tests (`bash scripts/e2e-local.sh`) need the local stack
  (`bash scripts/local-stack.sh up`) and never touch the hosted project.
- Cloudflare Pages builds `chronicle-cloud/` from the release branch `claude/chronicle-release-ready`.
- Privacy is enforced in PostgreSQL row-level security; never weaken it in the browser instead.
- Never commit secrets, campaign exports, player personal data or purchased model files.
