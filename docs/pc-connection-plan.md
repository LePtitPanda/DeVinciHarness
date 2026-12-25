# Plan: connect the tablet to the PC

Status: steps 1 to 3 are built. For step 4 the tablet pairs with the PC's Tailscale address, which also works at home; the second address is not built. Written 2026-12-25.

Goal: the tablet and the PC share the same memory, and the tablet can use Claude
through the PC, at home and at school. When the PC is off, the tablet keeps
working on its own copy.

## 1. What the owner decided

| Question | Decision |
|---|---|
| Same lesson continued on both devices | Keep both. The newest stays the lesson; the other becomes a second lesson, "… (from tablet)" or "… (from PC)" |
| Lesson deleted on one device | The other device asks before deleting it there |
| Closing the PC window | Once a tablet is paired, the app keeps running as an icon near the clock, with Quit in its menu. It does not start with Windows |
| When to sync | By itself, plus a "Sync now" button that shows the last sync time |
| Also synced | AI model choices, AI instructions, look and theme, API keys |
| Never synced | Passwords, school sign-ins, ChatGPT/Copilot/Grok sign-ins, the Claude sign-in |
| Claude selected but PC out of reach | Say so, with "Try again" and "Use <other model> for this lesson" |
| Pairing | Type the PC's address and a short code on the tablet, once |
| School | Tailscale |

## 2. What it will look like

**On the PC:** a new Settings page, "Tablet".
- Off by default. Turning it on shows the PC's address and a code that works once, for 5 minutes.
- After pairing: the tablet's name, the last sync, and "Remove tablet".
- The first time, Windows asks whether to allow the app on the network. the owner answers it: private networks only.

**On the tablet:** a new Settings page, "PC".
- Address and code fields, then "Connected" or "PC not reachable", the last sync time and "Sync now".
- "Waiting for you": lessons that were deleted on the other device, each with Delete or Keep. The PC shows the same list on its page.
- Claude models appear in the model list once the PC is paired and has Claude turned on.

## 3. How it works

### The link
- The PC opens one extra, encrypted port. It answers only the few requests listed here. The app's normal port stays private to the PC, as today.
- Encryption uses a shared secret (TLS-PSK), so it needs no certificates and no new dependency. **Tested on 2026-12-25 on both the PC and the tablet:** the right key connects and streams; a wrong key is refused.
- The pairing code has 10 characters, works once, expires after 5 minutes and stops after 5 wrong tries. It is only used to agree on a long random key, which is then stored encrypted on both devices.
- One tablet at a time. Pairing another one replaces it.

### Sync
The tablet always starts it. Both sides compare what they have with what they had
after the last sync. That is how the app can tell "new here" from "deleted there".

| Data | How two versions are joined |
|---|---|
| Lessons | Changed on one side: copy it. Changed on both: if one simply continues the other, keep the longer one. Otherwise keep both |
| Knowledge graph | Line by line: additions from both sides are kept. Removals that belong to a deleted lesson wait for the same yes as the lesson |
| Graph positions, folders, subjects | Item by item. Changed on both: the latest change wins |
| Flashcards | Card by card. All reviews from both sides are kept; the next date follows the latest review |
| Drawings | Page by page. Changed on both: keep both |
| De Vinci files | Copied when missing. The timetable link syncs; build leftovers from C# exercises do not |
| Model choices, instructions, theme, keys | Item by item. Changed on both: the latest change wins |

Safety rules:
1. Before a sync changes anything, the old version of each changed file is kept for 30 days.
2. A lesson that is being answered right now is skipped until it is finished.
3. A sync that is cut off half-way changes nothing that is not complete, and the next one continues.
4. If the two apps use different data versions, sync stops and says which one to update.
5. The very first sync never deletes anything. It only adds.

### Claude through the PC
- The lesson keeps running on the tablet. Only the question to Claude goes to the PC, which starts Claude Code there and streams the answer back.
- Claude's tool requests (questions, graph, drawings) are carried out on the tablet, so its lesson and graph stay correct.
- The PC refuses if Claude is turned off in its own settings. The usage counts on the account Claude Code is signed in to on the PC.

### School
- the owner installs Tailscale on both devices and signs in personally. The app never sees that account.
- The tablet remembers two addresses, home and Tailscale, and uses whichever answers.

## 4. Order of work

Each step ends with a test on the real tablet and stops for the owner's OK.

**Step 1 – Link and pairing.** PC port, code, tray icon, both Settings pages.
Done when: the tablet shows "Connected"; a wrong code, an expired code and a removed tablet are all refused.

**Step 2 – Sync at home.** First on copies of the data, then on the real data after a backup of both devices.
Done when: both devices list the same lessons, graph, cards and drawings, and these cases were tried for real: same lesson on both, deleted on one, Wi-Fi cut in the middle, different app versions.

**Step 3 – Claude through the PC.**
Done when: a full lesson with questions works on the tablet, Stop really stops it on the PC, and turning the PC app off gives the message with the two buttons.

**Step 4 – School.** Tailscale, the second address, and a test on mobile data before trying it at school.

## 5. Limits to know about

- **A sleeping PC is unreachable.** The tray icon does not keep it awake. For Claude at school, the PC must be on, awake, and the app started before leaving.
- **Lessons on the PC mention files on the PC.** Some contain paths of files there. The lesson text will open on the tablet, but such a file may not. Step 2 starts by checking what those paths are used for. Files attached on the tablet are copied to the PC.
- **Similar graph points can appear twice** if both devices learn the same idea while apart. They are kept as two points, not merged.
- **API keys on both devices** means a lost tablet holds them. They are encrypted there, but should then be replaced.
- **The school's network may block Tailscale,** and Android runs only one VPN at a time.
- **The PC app must be updated too.** Building it for the owner's own PC is part of step 1. Publishing a release is not; that stays a separate decision.

## 6. For the person building it

- **Listener:** `https.createServer` with `pskCallback`, `ECDHE-PSK-CHACHA20-POLY1305`, TLS 1.2, inside the desktop server process, because it needs `stores` and `streamClaudeCode`. Do not widen `HOSTNAME` or `apiRequestRefusal`. Derive the pairing key from the code with scrypt.
- **Tray:** `window-all-closed` in `electron/main.cjs` quits today; change it only when a tablet is paired.
- **Change detection:** content hashes, not `updatedAt`. `saveTree`, `saveSettings` and `renameChat` deliberately leave `updatedAt` alone.
- **Graph:** three-way merge over the set of JSONL lines (nodes, chains, sessions, coverage). `rewriteLedgers` edits surviving lines on a purge, which a line-set merge sees as remove plus add.
- **A kept second lesson** needs a new chat id, its coverage rows copied to that id (or the graph extracts it again), and its drawings re-pointed.
- **Plugins hold state in memory.** `plugins/flashcards/src/store.cjs` would overwrite a file changed behind its back, and De Vinci keeps parsed events. Both need a merge call inside the plugin, never a direct file write.
- **Other caches:** check settings, themes, prompts and custom providers for the same problem, and emit the existing `chats-changed`, `sources-changed` and `record-changed` events after a sync.
- **Keys** go through the key store's own functions; `auth.json` is sealed per device and must not be copied.
- **Claude seam:** the stream function passed to `createClaudeCodeProvider` in `src/agent/models.ts`. On Android with a paired PC, use one that posts model id, context, reasoning level and session id, and reads events back line by line. Prefix the session id with the device, so held processes are never shared. `claudeCodeAvailable()` then means "paired, and the PC says yes".
- **Tests:** merge rules get unit tests with two temporary data folders; pairing and refusal get tests against a real listener.
