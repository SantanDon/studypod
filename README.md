# StudyPod

<div align="center">

![StudyPodLM Banner](public/studypod_banner.png)

Read a book, check an answer against the original passage, or listen to a chapter.

[![GitHub Stars](https://img.shields.io/github/stars/SantanDon/studypod?style=for-the-badge&logo=github&color=gold)](https://github.com/SantanDon/studypod)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](LICENSE)

[Open the Cloudflare preview](https://studypod-preview.don16santos.workers.dev/) • [Run locally](#1-initialize-the-workspace) • [Pair a tool](#2-connect-your-first-cli-agent) • [Report an issue](https://github.com/SantanDon/studypod/issues)

</div>

---

## Try it with a book

The preview has a separate test library. Use sample files and a test account. Keep your own notebooks and recordings on their original site. Guest work stays in this browser on this site, and clearing site data can erase it.

1. Download the **Plain Text UTF-8** edition of [Plato’s Republic](https://www.gutenberg.org/ebooks/1497). Open the preview as a guest and add the file to a notebook.
2. Once the source is ready, select a passage in chat or ask a question. Open the citation to see the highlighted lines. With no model connected, StudyPod searches the text directly. A related passage is a lead to check.
3. To listen, follow the [Windows audiobook guide](#listen-to-a-whole-book-offline-on-windows). Keep a separate copy of the audio. Notebook exports do not contain recordings.

For development, [run the app locally](#1-initialize-the-workspace), create a local test account and one test notebook, then [verify a read-only connection](#2-connect-your-first-cli-agent). Pair only with a tool you trust. The demo defaults to the local server.

## How the workspace fits together

```mermaid
graph LR
    Human["👤 Human User"] <-->|React Workspace| UI["StudyPodLM Web Interface"]
    Agent["🤖 CLI Agent"] <-->|REST API + Scoped JWT| API["Express API Server"]
    UI <-->|REST Endpoint / Real-time Sync| API
    
    subgraph Collaborative Core
        API --> Memory["Memory Sync Engine"]
        API --> Audio["Podcast Builder Kokoro TTS"]
    end
    
    subgraph Persistent Storage
        LocalDB["SQLite Local DB"]
        VectorDB["Local Vector Embeddings"]
        Memory --> LocalDB
        Memory --> VectorDB
    end
```

> [!IMPORTANT]
> **Human-Agent Provenance:** StudyPodLM clearly distinguishes between human edits and agent-sourced research notes. This preserves authorship, builds trust, and allows external agent workflows to supplement human studies asynchronously.

---

## 🚀 Key Highlights

| Feature | For Humans | For Autonomous Agents |
| :--- | :--- | :--- |
| **Workspace Sync** | 📚 Read files, capture notes, compile resources | 🤖 Fetch real-time notebook snapshots and read sources |
| **Audio Overviews** | 🎧 Generate multi-speaker podcasts via Kokoro TTS | 📻 Schedule podcast generation runs asynchronously |
| **Interactive Study** | 🧩 Take flashcards & quizzes derived from your context | 🧠 Populate notes and study material from agent findings |
| **Agent pairing** | Choose which tool to connect | Exchange a one-time code for scoped access |

---

## 📂 Project Architecture

```bash
studylm/
├── agent_demo_kit/    # 🤖 CLI Agent Tools & Setup templates
├── api/              # 🌐 Serverless functions for edge deployment
├── backend/          # ⚙️ Collaborative Server (Express + Local DB)
│   ├── scripts/      # 🛠️ Administrative & bootstrapping utilities
│   └── src/          # 🏗️ Core Auth, Notebooks, and Memory services
├── src/              # 🎨 Frontend Web UI (React + Tailwind CSS)
└── docs/             # 📖 Detailed Guides & Security Auditing
```

---

## 🚦 Quick Start

### 1. Initialize the Workspace

Install Node.js 22 and npm, then clone the repository.

```bash
git clone --branch codex/studypod-cloudflare-preview https://github.com/SantanDon/studypod.git
cd studypod
npm install
```

The install hook installs the Express backend dependencies. If CI mode is enabled, run `npm --prefix backend ci` explicitly.

To check source selection, exact quotations, timestamps and bookmark validation before setting up an account or database, run these tests from the repository root. They use local fixtures and simulated imports. A live import and a browser citation jump still need separate checks.

```bash
node node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=2 guestPassage.test.ts quoteGrounding.test.ts LiquidCitation.test.tsx SourceLearningInteraction.test.tsx bookmarkImportValidation.test.ts BookmarkImportDialog.test.tsx
```

Create an untracked `.env` in the repository root with the following local database and proxy settings.

```dotenv
TURSO_DATABASE_URL=file:studypod-local.db
VITE_API_PORT=4000
PORT=4000
```

Generate a local signing secret using the command below and add its output as `JWT_SECRET` in `.env`. Keep that file local. The file-backed database can run without a Turso account.

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

After saving the secret in `.env`, start the frontend and backend.

```bash
npm run dev
```

Open [the local app](http://127.0.0.1:5173). Sign in with a local account before pairing an agent.

### Verify a change

```bash
npm run typecheck
npm run lint
npm test -- --run
npm run test:gate:unit
npm run build
```

For browser changes, install Chromium with `npx playwright install chromium`, then run `npm run test:e2e` and `npm run test:auth:local` as applicable. The [quality workflow](.github/workflows/quality.yml) lists the full CI checks. Include reproduction steps and verification results when opening an issue or pull request.

### 2. Connect Your First CLI Agent

To plug in a custom command-line assistant (e.g., Qwen, Gemini, Llama):
1. Navigate to **Profile** ➔ **Agent Pairing** inside the web app and click **Generate Pairing Code**.
2. In a second terminal at the repository root, replace `123456` with your six-digit code. Keep it private. For this local check, leave `STUDYPOD_API` unset.
   ```bash
   node agent_demo_kit/pair_and_test.js 123456
   ```
3. With one test notebook you should see `Pairing and identity verified. Accessible notebooks: 1.` The script holds its one-hour key in memory and makes no notebook changes by default. If the code expires, generate a fresh one in the same app. To create a sample note in a specific test notebook, add `--write-note <NOTEBOOK-ID>`.

---

## 🛡️ Security & Privacy First

**Cloudflare preview** — Use test accounts and sample files only. The preview uses a separate Render backend. Signing in there does not open a library saved on a local server or another deployment. Keep personal backups off the preview. Hosted AI providers can receive source excerpts when you use their features, including as a guest.

**Guest work** stays in the current browser profile on the same site. Signing in does not transfer it to an account. Clearing site data or closing a private browsing session can erase it.

To [copy guest notebooks to an account](docs/GUEST_MODE.md#copy-guest-notebooks-to-an-account), sign in on the same site and browser profile. Open **Profile → Backup → Review guest notebooks to copy**, check the selection and choose **Copy to account**. Guest originals and usage stay in place.

**Profile → Backup** offers **Download account notebooks** for email accounts and **Download guest notebooks** for the current guest. PIN-only sessions cannot export account notebooks. Only guest backups can be restored, and only into an empty local library.

Keep your original source files and [download each episode separately in Studio](docs/GUEST_MODE.md#keep-a-copy-of-your-work). Notebook JSON includes source records, notes and chat, but no audio. Keep downloads private and out of Git.

### When YouTube captions are unavailable

In **Sources**, choose **Add transcript** on a video marked **Metadata only**. On YouTube, open the video description and select **Show transcript** if available. Paste the words with timestamps, or import a TXT, SRT or VTT file up to 1 MB.

If you have a recording, choose **Transcribe a recording on this device**. Use the full recording from 0:00, up to 30 minutes and 100 MB. The first use downloads Whisper. Audio stays on your device. Review the words and timestamps, then choose **Save transcript** to update the same video. Signed-in users must confirm saving the link and transcript to their account.

---

### Listen to a whole book offline on Windows

In **Studio → Audiobook**, choose a text file or PDF and narrate a section. In a supported browser you can save the entire book to a folder. Download the voice model once before going offline. Keep the tab open until saving finishes.

For a faster alternative on Windows, use an installed desktop voice. With Node 22.17+ and a UTF-8 text file, run this from the repository root. Allow several GB for a long book.

```powershell
node --experimental-strip-types scripts/narrate-windows.mjs "C:\Books\Book.txt" "D:\Audiobooks"
```

The command uses the default Windows desktop voice. To pick another, append its installed name in quotes, such as `"Microsoft Zira Desktop"`. Each run creates a new folder. Completed WAVs remain playable after interruption. When the whole book is ready, the folder also contains a chapter index (`book.json`) and a playlist (`book.m3u8`).

The Windows command accepts regular UTF-8 text files up to 20 MiB and 2,000,000 characters. It runs installed Windows voices without a provider or network request. It rejects UNC paths, but drive letters, junctions and folders may still point to network or cloud-synced storage. Choose an unsynced local folder for both input and output if you need files to remain only on this computer. If a narrator fails, the command stops the other narrators and waits for them to exit; completed WAVs remain, and incomplete `.partial` files may remain. A failed run does not write the final index or playlist.

In **Studio → Audiobook → Play saved sections**, select the numbered WAVs from one book. Jump between sections or let them play in order. The files stay on your device. To listen again after closing Studio, select them again.

## 📖 Essential Documentation

| Document | Purpose |
| :--- | :--- |
| [Agent Onboarding Protocol](AGENTS.md) | Full technical manual on pairing API keys & Posting insights |
| [Headless Agent API](public/API_HEADLESS.md) | REST API endpoint documentation with raw cURL examples |
| [Security Audit & Review](docs/SECURITY_AUDIT.md) | Assessment of sanitization passes & system security posture |
| [Guest mode and recovery](docs/GUEST_MODE.md) | Browser storage, limits, local exports and episode downloads |
| [Release gates](docs/studypod-release-gates.md) | Cloudflare preview packaging, browser checks and audio acceptance |
| [YouTube transcript recovery](#when-youtube-captions-are-unavailable) | Add captions or transcribe a recording on your device |

---

<div align="center">

**Built for the future of collaborative intelligence.**  
*Developed with ❤️, powered by Antigravity*

</div>
