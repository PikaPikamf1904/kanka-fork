# Chronicle

A private campaign wiki for a Dragonlance: Shadow of the Dragon Queen game. It runs on Cloudflare Pages
with a Supabase database; players read what the DM has revealed, enforced by PostgreSQL row-level
security.

This repository began as a fork of [Kanka](https://github.com/owlchester/kanka). Chronicle does not use
Kanka's code: the Kanka application was removed from this branch, and its history remains in Git.
Campaign content was imported from a Kanka export (`chronicle-cloud/importer/`).

| Folder | What it holds |
|---|---|
| `chronicle-cloud/` | The app: React + TypeScript + Vite, Pages Functions, Supabase migrations, tests |
| `chronicle-cloud/mcp/` | The Chronicle MCP worker |
| `plugins/chronicle/` | The Chronicle plugin for AI assistants |
| `docs/` | Setup, architecture, security, guides and release notes |

Start with `chronicle-cloud/README.md`. Deployment: `docs/deployment/cloudflare-supabase-setup.md`.
