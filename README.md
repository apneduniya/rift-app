<h1 align="center">Otie 🦦</h1>

<p align="center">Your <b>family's AI, on WhatsApp</b>. It remembers the week, spots the clash, and <b>asks before it acts</b> 💬</p>

<div align="center">

[![Live at heyotie.com](https://img.shields.io/badge/Live-heyotie.com-2F5BEA?style=for-the-badge)](https://heyotie.com)
[![TypeScript](https://img.shields.io/badge/TypeScript-monorepo-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](packages)
[![Next.js](https://img.shields.io/badge/Next.js-16-111114?style=for-the-badge&logo=nextdotjs&logoColor=white)](apps/web)
[![Postgres](https://img.shields.io/badge/Postgres-18-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](packages/db)

</div>

<p align="center">
  <a href="https://heyotie.com"><img src=".github/assets/site.webp" alt="Scrolling through heyotie.com, from the headline to how Otie helps a family" width="1000"></a>
</p>

<p align="center"><i>The live site. "Rift" is the code name you'll see everywhere in here.</i></p>

## 🎥 DEMO

**👉 [heyotie.com](https://heyotie.com)**

<p align="center"><a href="https://app.heyotie.com"><img src=".github/assets/portal.webp" alt="The sign-up portal, with Otie the otter and an example chat" width="820"></a></p>

## 📙 Features

- 💬 **Just WhatsApp**: text, voice notes, photos and documents. Everyone in the family gets a private chat.
- 📅 **Speaks first**: a morning brief, a pickup clash, a form that's due.
- ✋ **Asks before it acts**: you see who it goes to and the exact words.
- 🧠 **Memory you can open**: every fact shows where it came from, and you can fix or delete it.
- 🔑 **Your own AI plan**: it runs on your Claude or ChatGPT account.
- 🔐 **A vault for logins**: passwords are encrypted and never shown to the model.
- 🌐 **A browser of its own**, for school portals and the web.

## 🧠 How it works

```mermaid
flowchart TB
    A[WhatsApp] <--> B[gateway]
    B <--> C[worker: durable workflows]
    C <--> D[box: one per family, runs their own AI]
    D --> E[toolhost: every action is checked here]
    E --> F[Mail and calendar]
    E --> G[Vault and browser]
    C <--> H[(Postgres)]
    I[Web portal] <--> H
```

Three ideas hold it together:

- **The AI can't act by itself.** Every action goes through one server that checks permission first.
- **Outside text is never an instruction.** An email can't tell Otie what to do.
- **A crash doesn't lose the thread.** Work resumes from the last finished step.

The full picture is in [the architecture](docs/architecture/overview.md), and every big choice has [its reasons written down](docs/adr/README.md).

## 🚀 Quick Start

**You need:** Node.js 24, [pnpm](https://pnpm.io), Docker, and Claude Code signed in. No phone: a WhatsApp simulator is included.

```bash
git clone https://github.com/apneduniya/rift-app.git
cd rift-app
pnpm install
pnpm dev:up
```

- Chat with it: http://localhost:4800
- Sign-up portal: http://localhost:3000/start

Stop with `pnpm dev:down`. Check your changes with `pnpm check`.

## 🗂 Project layout

| Path                                                       | What's inside                                       |
| ---------------------------------------------------------- | --------------------------------------------------- |
| [`apps/gateway`](apps/gateway)                             | WhatsApp in and out                                 |
| [`apps/worker`](apps/worker)                               | Conversations, routines and approvals               |
| [`apps/box`](apps/box)                                     | The small agent inside each family's machine        |
| [`apps/toolhost`](apps/toolhost)                           | The only way the AI can do anything                 |
| [`apps/vault`](apps/vault), [`apps/browser`](apps/browser) | Logins, and the browser that uses them              |
| [`apps/web`](apps/web)                                     | The portal                                          |
| [`packages`](packages)                                     | Shared code: database, policy, tools, crypto, evals |
| [`docs`](docs/README.md)                                   | Product, architecture, decisions and research       |

## 🤗 Working on it

People and coding agents both start at [AGENTS.md](AGENTS.md). `launch` is the main branch, and every change gets there through a small pull request.

## 🧾 License

No open-source licence yet, so all rights are reserved: you're welcome to read the code, but please ask before reusing it. [`packages/agent-driver`](packages/agent-driver) contains Apache-2.0 code and keeps [its own notice](packages/agent-driver/NOTICE).

<p align="center">Made with ❤️ by the Otie team</p>
