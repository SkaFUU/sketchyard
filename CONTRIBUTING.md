# Contributing

Thanks for your interest! Sketchyard is a small project; the most helpful things right now are:

- **Bug reports** with board, version and the relevant log part.
- **Board reports** – "works on X" is as useful as "fails on Y" (use the *Board support* template).
- **Examples** for the device library that solve a real task.

## Pull requests

Please open an issue first for anything bigger than a small fix, so we can agree on the approach.

```sh
npm install
npm run build
npm test
cd web && npx svelte-check --threshold error
```

- UI and server texts are English in the code, German translations live in
  `web/src/lib/i18n/de.ts` and `server/src/i18n/de.ts`; `npx tsx tools/test/i18n-check.ts` finds
  missing keys.
- Documentation: the pages in `site/docs` and `site/de/docs` are generated. Edit
  `tools/docs/pages/{en,de}/*.md` (component pages: `tools/docs/components.ts`), then run
  `npx tsx tools/docs/build.ts`. `npx tsx tools/test/docs-check.ts` checks content and links,
  `--bauen` also builds every code example against a running instance.
- Device library: keep `loop()` non-blocking and test on real hardware if you can; say which board
  you used.
- Never commit passwords, tokens or home IP addresses (also not in screenshots or logs).

**License of contributions.** Contributions to the app (`server/`, `web/`, `tools/`, `ha-app/`)
are licensed under the GNU AGPL-3.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)) **and** require the
[Contributor License Agreement](CLA.md): you keep your copyright and allow the maintainer to also
license your contribution under other terms (for example a commercial license). Tick *"I agree to
CLA.md"* in the pull request. Contributions to the device library (`device-lib/Sketchyard/`) are
accepted under MIT ([device-lib/Sketchyard/LICENSE](device-lib/Sketchyard/LICENSE)), no CLA
needed. New source files start with the SPDX lines of their part.