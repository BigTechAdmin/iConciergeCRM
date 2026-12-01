# Dependency lifecycle policy (build 56, remediation plan ARC-08)

## What is in use at build 56

| Component | Version | Where |
|---|---|---|
| Node.js | 22 (LTS line) | API, build tools, launchers, API image |
| NestJS | 10.4 | API |
| TypeScript | 5.6 (web, API), 5.9 (resident app) | all |
| React | 18.3 (staff), 19.3 (resident) | web apps |
| Vite | 5.4 | staff app build |
| Expo / React Native | 58 / 0.88 | resident app |
| PostgreSQL | 16 (server may run up to 18; the API image carries the version 18 client) | database |
| node-postgres (pg) | 8 | API, db tools |
| nodemailer | 9 | API |

## The policy

1. **Supported versions only in production.** Each component runs a version its maintainers still support with security fixes. Check every quarter (endoflife.date, the project's own release page), and record the result here.
2. **Locked trees.** Every package keeps its package-lock.json; images and installs use `npm ci`. No dependency is added without a recorded reason, and none with native code (the offline install depends on pure JavaScript).
3. **Audit on every release.** `npm audit --omit=dev` for apps/api, apps/web, apps/mobile and db; critical and high findings are fixed, or written down below with why they remain and when they will be fixed. `node db/secret-scan.js` runs in the gate.
4. **One major upgrade per build**, with nothing else changing in that build, so a regression points at one cause. The full gate must pass before and after.
5. **Staff app, resident app and API upgrade separately.**

## Upgrade order

1. **NestJS 10 to 11 to 12** (API). Clears the remaining high audit findings in body-parser and multer, which arrive through @nestjs/platform-express.
2. **nodemailer 9 to 10** (API). Clears the remaining high finding. Email is off on demonstration and test councils, which limits the exposure meanwhile.
3. **Vite 5 to current** (staff app build only).
4. **React 18 to 19** (staff app), to match the resident app.
5. **PostgreSQL 16 to 17 or 18** on servers, after a restore drill on the new version.

## Findings carried at build 56

| Package | Severity | Why it remains | Fix |
|---|---|---|---|
| body-parser, multer (through @nestjs/platform-express) | High | Needs NestJS 12 (a major upgrade) | Upgrade step 1 |
| nodemailer | High | Needs nodemailer 10 (a major upgrade) | Upgrade step 2 |
| @nestjs/core, @nestjs/common, qs, file-type | Moderate | As above | Upgrade step 1 |
| @expo/cli, zod (resident app tooling) | High | Build-time tools for the resident app | With the next resident app build |

Fixed in build 56 by in-range updates: proxy-addr (critical) and @xmldom/xmldom (high).
