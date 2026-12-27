# <picture><source media="(prefers-color-scheme: dark)" srcset="apps/docs/src/assets/tuki-dark.svg"><img src="apps/docs/src/assets/tuki-light.svg" width="200" alt="Tuki"></picture>

Tuki runs coding agents on your computer. Review changes beside the chat, then pick up the same thread on your phone.

**[Quickstart](https://docs.tuki.run/quickstart)** · **[Pair a phone](https://docs.tuki.run/guides/phone)** · **[Documentation](https://docs.tuki.run)** · **[Contributing](CONTRIBUTING.md)**

<picture>
  <source media="(max-width: 639px)" srcset="apps/website/src/assets/workspace-chat.png">
  <img src="apps/website/src/assets/workspace-review.png" alt="The phone shows an approval request for the search fix. The watch preview shows a microphone and Reply on a finished thread.">
</picture>

> [!NOTE]
> **Preview** · Tuki runs on Windows, macOS and Linux. There’s no stable release yet. Phone access is off by default. Use a phone browser or build the native iOS or Android app locally.
>
> **In development** · Local builds for [Apple Watch and Wear OS](https://docs.tuki.run/guides/phone#apple-watch-and-wear-os) let you read, reply and approve commands while your phone stays locked in your pocket.

## Why Tuki

- **Step away mid-task.** Your agent keeps working while Tuki runs on your computer. [Open the thread on your phone](https://docs.tuki.run/guides/phone#continue-a-chat) to check a diff, approve a command or finish a draft you started at your desk.
- **Go from diff to pull request.** [Inspect edits](https://docs.tuki.run/guides/files-and-git), run tests in the terminal and try the result in a browser tab. Commit and follow [GitHub checks](https://docs.tuki.run/guides/github) in the same window.
- **Choose your agent.** Connect Claude Code, Codex or another [ACP](https://agentclientprotocol.com) agent with its own login or API key. [Switch agents](https://docs.tuki.run/guides/handoffs) in the same thread or edit a handoff before sending it.
- **Work in parallel.** Ask a question in a [side chat](https://docs.tuki.run/guides/side-chats) or [delegate a task](https://docs.tuki.run/agents/delegation) to another agent in a separate Git worktree.
- **Automate recurring work.** [Schedule a prompt](https://docs.tuki.run/guides/scheduled-tasks) or [run two reviews in parallel](https://docs.tuki.run/guides/workflows#run-two-reviews-in-parallel) and pause for approval. Both features are experimental in [Settings → Lab](https://docs.tuki.run/guides/settings#try-experimental-features-in-lab).
- **No Tuki account.** Tuki stores chats, drafts and settings on your computer. Sign-in credentials stay with each agent. Agents send what they read to their own providers.

## Install

Check [GitHub Releases](https://github.com/yuvalb/tuki/releases) for the latest nightly. [Verify and install a preview](https://docs.tuki.run/nightly) or [build from source](#build-from-source). To host Tuki on a machine without a display, [run the CLI and pair a browser or phone](https://docs.tuki.run/guides/headless).

Tuki opens your first chat in **No Project**. [Choose an agent](https://docs.tuki.run/agents/setup) and [start a conversation](https://docs.tuki.run/quickstart#your-first-chat). Choose **Open project** when you want to work in a folder you trust.

## Build from source

Install [Git](https://git-scm.com/downloads), the build tools for your system, [rustup](https://rustup.rs/) and [moon](https://moonrepo.dev/docs/install), in that order.

| System | Build tools |
| --- | --- |
| Windows | [Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/#build-tools-for-visual-studio) with **Desktop development with C++** |
| macOS | Xcode Command Line Tools (`xcode-select --install`) |
| Linux | Your distribution’s C/C++ toolchain, such as `build-essential` on Ubuntu or Debian |

Open a new terminal so it can find the tools you installed. If you already have a checkout, open its folder and skip `git clone` and the line after it. Install the pinned Node.js, pnpm, Rust and project dependencies. If rustup asks for a toolchain name, update rustup and try again. If the install stops with `fetch failed`, run the last command again. On Windows, the first line allows local scripts in this terminal only. Run it again in each new terminal before you start Tuki.

**Windows · PowerShell**

```powershell
Set-ExecutionPolicy -Scope Process RemoteSigned -Force
git clone https://github.com/yuvalb/tuki.git
Set-Location tuki
moon setup
rustup toolchain install
$env:Path = (Split-Path (moon bin node)) + ";" + $env:Path
& (moon bin pnpm) install --frozen-lockfile
```

**macOS and Linux · Unix shell**

```sh
git clone https://github.com/yuvalb/tuki.git
cd tuki
moon setup
rustup toolchain install
export PATH="$(dirname "$(moon bin node)"):$PATH"
"$(moon bin pnpm)" install --frozen-lockfile
```

Start the desktop app in the same terminal. The first build can take several minutes.

```sh
moon run desktop:start
```

For the web app, run `moon run web:start` and open the private link it prints. It starts the server if needed. If the command keeps running, leave that terminal open.

> [!WARNING]
> The link grants access to your files, terminal and agents. Keep it private. Never forward this port.

For Android, iOS, Wear OS and Apple Watch, see the [mobile build instructions](apps/mobile/README.md). [DEVELOPMENT.md](DEVELOPMENT.md) covers profiles, running clients together, tests and the code layout.

## Documentation

- [Set up an agent](https://docs.tuki.run/agents/setup) and [add one from the registry](https://docs.tuki.run/agents/registry)
- [Choose a model, effort and approval mode](https://docs.tuki.run/agents/setup#choose-a-model-or-mode)
- [Choose what agents can do](https://docs.tuki.run/agents/permissions)
- [Share threads between desktop and web](https://docs.tuki.run/desktop-and-web) or [pair a phone](https://docs.tuki.run/guides/phone#pair-your-phone)
- [Explore agent instructions and skills](https://docs.tuki.run/agents/sessions#explore-contexts) or [profile a thread](https://docs.tuki.run/guides/activity)
- [Find a feature](https://docs.tuki.run/reference/features), [settings and files](https://docs.tuki.run/reference/configuration) and [troubleshooting](https://docs.tuki.run/troubleshooting)

## How it fits together

A Rust server runs the agents over ACP and stores conversations in a local SQLite profile. Electron, web, Android and iOS share one React client. A separate web host serves the browser app and connects it to the same server.

| Package | Role |
| --- | --- |
| [`apps/cli`](apps/cli/README.md) | Headless startup, private access, device management and per-user services |
| [`apps/server`](apps/server/README.md) | Workspace API, conversations, agent processes, files, Git, terminals, browser tabs and storage |
| [`libs/protocol`](libs/protocol/README.md) | Shared launch events, messages and protocol versions |
| [`libs/client`](libs/client/README.md) | Shared React views, state and platform interface |
| [`libs/packaging`](libs/packaging/README.md) | Shared release steps for the installers and CLI archive |
| [`apps/desktop`](apps/desktop/README.md) | Electron app, installers and the end-to-end tests |
| [`apps/web`](apps/web/README.md) | Browser entry, web host and private browser link |
| [`apps/mobile`](apps/mobile/README.md) | Capacitor phone apps and native Apple Watch and Wear OS companions |
| [`apps/docs`](apps/docs/README.md) and [`apps/website`](apps/website/README.md) | The user guides and the landing page |

## Contributing

Contributions are welcome. Start with an issue and read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request: it explains how changes are accepted, the sign-off on each commit and how to disclose AI assistance. [DEVELOPMENT.md](DEVELOPMENT.md) covers building and checking your change, and [AGENTS.md](AGENTS.md) lists the project rules. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). [Governance](GOVERNANCE.md) explains how decisions are made.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in a public issue. The same page describes what Tuki can access on your computer.

## License

Tuki is licensed under [Apache-2.0](LICENSE). You can sell copies and commercial forks under that license. See the [trademark and branding policy](GOVERNANCE.md#trademark-and-branding-policy) for how to describe your product and use the Tuki name, logo and app icon.

Third-party packages keep their own licenses. A desktop package includes Electron, Node.js and npm. Review the [dependency policy](DEVELOPMENT.md#dependencies) and redistribution terms before sharing a build.

Claude Code, Codex and other agent names identify the programs Tuki can run. Tuki isn't affiliated with or endorsed by their makers.
