# Double Acquire - Multiplayer (Deployed on Render)

**Live site:** https://acquire-game-kc6g.onrender.com

**Current build:** 44 (visible in the top banner, lobby title "Multiplayer Junction (build 44)", and over the board as "build 44". Force for fresh deploys. If UI shows old while dashboard claims higher: git pull (or reset --hard + clean) in correct acquire-game-github folder, Clear cache & deploy on CLIENT Render service (the acquire-game-kc6g... one -- NOT the WS server), incognito + F12 Network "Disable cache" + Ctrl+Shift+R, check for NEW index-*.js/css hashes. Local: double-click start-dev.bat to see live BUILD + confirm no parse/runtime error screen. See App.tsx EOF for details.

**Server (for WS connections):** Use `acquire-game-server.onrender.com` in the in-game "Join Multiplayer Lobby" UI (the client auto-uses `wss://` for cloud domains).

**Status:** Complete multiplayer implementation:
- 6-seat lobby (sit, stand, ready, start when 2+ ready)
- Central deck on server (First Pieces + initial hands + ongoing draws)
- Enforced turns (only current player can place/buy/resolve)
- Full stock system: central bank (50/hotel), buys update live for all, founder free share
- Complete rules: placement, founding, chain growth/joining, multi-mergers, stock resolution (sell 1 or trade 2:1 per absorbed hotel, in player order), end-game step-by-step liquidation with rankings.

## Deployment
GitHub main → Render auto deploys (client static + server WS service).

To play on live: open the site, use the lobby button, enter the server subdomain if not pre-filled.

## Local run (for dev/testing)
```bash
npm run dev          # client
# In another terminal for server:
cd server && node server.js
```

See `server/README.md` for more.

## Working with Grok for updates/tweaks
The source is this GitHub repo.

- I have a synced clone of it in the environment.
- Describe the change or bug ("mergers not coloring the full chain on remotes", "trade not deducting shares from absorbed hotel", "add X feature").
- I will read files, make targeted edits with tools, commit here.
- Push (you do `git pull && git push` on your machine, or provide a PAT and I can push from here).
- Render will redeploy the update.

This GitHub + Render flow is the clean way to iterate without local hosting hassles.

See the parent `Acquire` folder docs for the full rules and plan.

Let's fix the remaining issues (merger visuals, resolution UX) or add polish next! Just say what to tackle.

## Build number protocol (for verifying updates)
- Every code change increments BUILD_NUMBER in src/App.tsx (and updates README + this note).
- After assistant commits the change, the new build # is reported explicitly (e.g. "New build is 44").
- On your machine: `git pull`, then push (or let assistant) so Render redeploys.
- Refresh the live site and confirm the on-screen build number matches before you test/play.
- This solves "was it actually updated? ran exactly same as before".

## How to run easily (Client UI + local testing)

**IMPORTANT for Windows users:** If you see "npm.ps1 cannot be loaded because running scripts is disabled", do **not** run `npm run dev` directly in PowerShell.

**Easiest:** Double-click the new `start-dev.bat` file in this (`acquire-game-github`) folder.

It uses the .cmd version of npm and avoids the PowerShell execution policy problem.

Alternative (recommended for troubleshooting):
- Double-click `Open-PowerShell-Here.bat` (in this folder) — it now launches with `-ExecutionPolicy Bypass`.
- Then inside that window try `npm run dev`.

Or use Command Prompt:
- Double-click `Open-Command-Prompt-Here.bat`
- Then `npm run dev`

Manual in PowerShell (temporary fix for the session):
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
npm run dev
```

The old `run-double-acquire.bat` in the parent folder still points at the stale `double-acquire` copy — avoid it for testing the latest code.

For the full multiplayer experience (client + server), also double-click `run-server.bat` in a separate window (it handles the WS server + opens browser).

## Multiplayer Server (Work in Progress)

To start the multiplayer server (for testing across computers):

**Double-click** `run-server.bat` (in this folder).

This will:
- Install server dependencies (first time)
- Start the WebSocket server in a new window
- Open the game in your browser (http://localhost:5173)

See `server/README.md` for more details on network testing.

**Note:** The client dev server (Vite) should be running separately (use start-dev.bat or `npm run dev`). The server bat opens the browser assuming the client is on 5173.

## Current State (as of now)

- You can see a 12x18 board (top + bottom sections)
- You have a hand of 7 tiles
- Click a tile in your hand → click an empty space to place it (visual only)
- Very basic "Reset" and "Buy Stock" buttons
- Real rules engine is being built in `src/game/` in parallel

This is intentionally rough right now so you can start seeing and testing the game feel quickly.

Next steps:
- Hook real placement + chain detection logic
- Add proper hotel selection when founding
- Improve visuals over time

See the parent folder for:
- DOUBLE-ACQUIRE-COMPLETE-RULES.md
- DOUBLE-ACQUIRE-ARCHITECTURE-AND-PLAN.md
