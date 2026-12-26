# GuildDesk

GuildDesk is a Windows desktop app for running a team of AI agents in one local workspace, using the model providers you choose.

![GuildDesk agent settings, showing four of the built-in agents](docs/assets/screenshot.png)

The interface is currently in Indonesian.

## Features

- **Agent team:** seven built-in roles (lead, product, research, frontend, coder, security, reviewer), plus custom agents with their own prompt, model, and reasoning level.
- **Project groups:** each chat group is tied to a folder on your computer. Mention an agent to give it work, and agents can hand tasks to each other.
- **Plan approval and Safe Mode:** approve or revise proposed plans. In Safe Mode, every terminal command waits for your approval.
- **Workspace tools:** agents can list, read, search, write, and patch files in the group's folder, and run terminal commands. Each action appears in the tool log.
- **Provider and model setup:** OpenAI-compatible, OpenAI Responses, Anthropic, and Google APIs, with model discovery and connection tests.
- **Token usage:** usage per message, plus a usage log you can filter by date, group, agent, and model.
- **Context compaction:** long conversations are compacted automatically as they approach the model's context limit.
- **Sound notifications:** optional alerts when an agent replies or needs your approval.

## Tech Stack

- **Desktop shell:** Tauri v2 (Rust)
- **Interface:** React, TypeScript, Vite, Tailwind CSS
- **Engine:** local Node.js server on `127.0.0.1:47821`, using REST and WebSocket
- **Storage:** SQLite through Node's built-in `node:sqlite`

## Getting Started

You need:

- Windows
- Node.js 22.13 or later
- Rust with the MSVC toolchain, Visual Studio C++ Build Tools, and the Windows SDK

Install dependencies from the project root:

```bat
npm ci
npm --prefix engine ci
```

Then run the engine and the app in two separate terminals:

```bat
npm --prefix engine start
npm run tauri dev
```

Once the app is open, add a provider and model on the **Model** page, then assign the model to your agents on the **Agent** page.

## Building the Windows Installer

```bat
npm run build:app
```

You can also run `build-app.bat`. The installers are written to:

- `src-tauri/target/release/bundle/nsis/` (EXE)
- `src-tauri/target/release/bundle/msi/` (MSI)

The installer includes the engine and its own Node.js runtime, so users do not need to install Node.js. The build needs an internet connection the first time.

## Data & Configuration

The installed app keeps its data in `%APPDATA%\GuildDesk\`:

| File | Contents |
| --- | --- |
| `guilddesk.sqlite` | Groups, messages, agents, and provider settings, including API keys |
| `.env` | Optional configuration |
| `engine.log` | Engine log |

In development, the database is `engine/data.local/guilddesk.sqlite`.

Two environment variables change these locations:

- `GUILDDESK_DATA_DIR`: absolute path of the data folder. Set it before opening the app.
- `GUILDDESK_DB_PATH`: path of a specific database file. This one can also go in `.env`.

## Verification

```bat
npx tsc --noEmit
npm --prefix engine run typecheck
npm --prefix engine test
npm run desktop:prepare
npm run test:desktop
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
```

`test:desktop` skips itself if port 47821 is in use, so close GuildDesk and any running engine first.

## Documentation

- [Development guide (Indonesian)](docs/development-id.md): packaging, moving data, engine lifecycle, and release tests
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## License

[MIT](LICENSE)
