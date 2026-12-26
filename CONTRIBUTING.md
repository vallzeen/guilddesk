# Contributing to GuildDesk

Thanks for helping out. Bug reports, fixes, and documentation improvements are welcome. For larger changes, please open an issue first so we can agree on the approach.

Found a security problem? Do not open an issue. Follow [SECURITY.md](SECURITY.md) instead.

## Development setup

You need Windows, Node.js 22.13 or later, and the Rust MSVC toolchain with Visual Studio C++ Build Tools.

```bat
npm ci
npm --prefix engine ci
```

Start the engine and the app in two separate terminals:

```bat
npm --prefix engine start
npm run tauri dev
```

## Before you open a pull request

Run the checks that apply to your change:

```bat
npx tsc --noEmit
npm --prefix engine run typecheck
npm --prefix engine test
```

If you changed anything in `src-tauri/`, also run:

```bat
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
```

CI runs the type checks and engine tests on every pull request.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
feat(chat): add message search
fix(engine): retry on dropped connections
docs: clarify installer steps
```

Common types are `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `build`, and `chore`. Keep each pull request to one topic.

Never commit API keys, `.env` files, or database files.
