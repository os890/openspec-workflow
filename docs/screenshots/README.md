# The screenshots of the docs

Takes every picture of `docs/images/` (not the animations) from sample projects: `world.mjs` builds them in an empty
home folder, `sessions.mjs` and `../../examples/demo-history` add simulated Claude Code sessions, `bin/` and
`claude.mjs` stand in for macOS tools and Claude Code. No model runs, and the container has no network.

```sh
podman build -t docs-shots --build-arg OPENSPEC_IMAGE=<image with the OpenSpec CLI in /opt/openspec> docs/screenshots
sh docs/screenshots/run.sh docs-shots                # all of them, into docs/screenshots/out/
sh docs/screenshots/run.sh docs-shots 'chat|ask'     # only these
```

Look at the pictures, then copy them to `docs/images/`. `scenes.mjs` and `scenes-more.mjs` say what each one shows.
