# Contributing to Cookrew

Thanks for helping. This page covers where work goes, how to test it, and how it ships.

## Reporting

Bugs and feature requests: open an issue using one of the forms. Include the version
from the app's About and the platform. Leave tokens, passwords and private hosts out of
logs and screenshots.

## Branches

- `dev` is the integration branch. Branch from it and target it.
- `main` follows releases. Nobody pushes to it directly.
- Keep a branch to one change. Rebase onto `dev` rather than merging it in.

## Building

The Electron app, the daemon, the CLI and the web console are TypeScript; see
[Development](README.md#development) in the README for setup. The native app under
`native/` is Go (`github.com/cookrew/cookrew-app/native`); see [native/README.md](native/README.md).

## Testing

Run the tests for what you touched, one file or one package at a time:

```bash
npx vitest run tests/<name>.test.ts
cd native && go test ./app -run '<TestName>'
```

CI selects checks on `dev` based on the changed files. To confirm that native tests
passed, check the `native` job's result. Each release's commit also goes to `main`, where
CI runs every test on every system beside the release.

A bug fix should come with a test that would have caught it.

## Commits

```
<type>: <what changed>
```

Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`. Say what the
change does, in a few words. Code, comments and identifiers are in English. No secrets,
tokens or private hosts in a diff.

## Releases

A release is a push to `dev`. Nobody bumps the version, merges `main` or pushes a tag
by hand. The Ship workflow (`.github/workflows/ship.yml`) cuts the next version from
`dev` when no release is building, and `release.yml` builds and publishes it. The tests
run beside the build and report; a red test is fixed in the next version.

To find which version carries a commit:

```bash
git fetch origin --tags
git tag --contains <sha> -l 'v*' --sort=v:refname | head -1
gh release view <tag>
```

## License

By contributing you agree that your contribution is licensed under the
[MIT License](LICENSE).
