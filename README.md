# VanguardWeb

A real-time multiplayer **Cardfight!! Vanguard** web application built with React, TypeScript, Vite, Express, and Socket.IO.

## Features

- **Real-time Cardfight!! Vanguard gameplay**: Server-authoritative game engine (`GameEngine`) covering RPS setup, mulligan, stand/draw/ride/main/battle/end phases, boosting, guarding, intercepting, drive/damage checks, trigger assignment, and card abilities.
- **Turn timer & game clock**: Server-enforced per-turn (`90s`) and opponent response (`45s`) countdowns with automatic pass/resolve on expiration and a live countdown clock in the playmat `PhaseBar`.
- **Card database & deck builder**: Built-in `CARD_DATABASE` with deck composition validation, starter vanguard selection, and up to 4 custom saved decks per user account (persisted on the server when signed in, or in `localStorage` for guests).
- **Game lobby, matchmaking & spectator mode**: Public/private room creation and search, ready-up deck selection, a **Quick Match** queue, and live **Spectate** support for ongoing public matches (with private hands hidden).
- **Accounts, stats & friends**: Optional registration/login with JWT sessions, win/loss/streak tracking, and friends online status.

## Project Structure

```text
VanguardWeb/
├── shared/                      # Shared types, card database, and ability definitions
│   ├── types.ts
│   ├── cardDatabase.ts
│   └── abilityDefinitions.ts
├── server/                      # Node.js + Express 5 + Socket.IO backend
│   ├── index.ts                 # HTTP server, Socket.IO handlers, matchmaking, timers
│   ├── auth/                    # Account registration, login, stats, friends, saved decks
│   ├── game/                    # GameEngine, combat, triggers, abilities, state projection
│   ├── middleware/              # Rate limiting
│   ├── rooms/                   # Room lifecycle and spectator management
│   └── tests/                   # Server unit tests (node --test via tsx)
└── client/                      # React 19 + TypeScript + Vite 8 frontend
    ├── src/
    │   ├── hooks/               # useSocket, useAuth, useSavedDecks, gameActionCoordinator
    │   └── components/
    │       ├── battle/          # ActionPanel, BattleArrow, TriggerReveal, AbilityOverlay, RPSOverlay
    │       ├── cards/           # VanguardCard, HandArea
    │       ├── field/           # Playmat, PlayerField, FieldCircle, DamageZone, DropZone, SoulViewer
    │       ├── overlays/        # StatsPanel, OptionsPanel
    │       ├── pages/           # AuthScreen, Lobby, DeckSelect, DeckBuilder, VanguardGame
    │       └── ui/              # PhaseBar (with countdown clock), PingCounter
    └── tests/                   # Client structure tests (node --test)
```

## Getting Started

### Prerequisites

- Node.js 20+
- Two terminal windows (one for the server, one for the client)

### 1. Install Dependencies

```bash
cd server && npm install
cd ../client && npm install
```

### 2. Start the Server

```bash
cd server
npm run dev
```

The server listens on port `3001` by default (`http://localhost:3001/health`).

### 3. Start the Client

In a second terminal:

```bash
cd client
npm run dev
```

Open `http://localhost:5173` in your browser.

## Running Checks & Tests

```bash
# Server
cd server
npx tsc --noEmit
npm test
npm run build

# Client
cd client
npx tsc --noEmit
npm test
npm run build
```

## Socket Events

**Client → Server:**
- **Rooms & Matchmaking:** `room:create`, `room:join`, `room:spectate`, `room:leave`, `room:list`, `matchmaking:join`, `matchmaking:leave`
- **Deck Select & Saved Decks:** `deck:select`, `deck:submitCustom`, `deck:ready`, `decks:list`, `decks:save`, `decks:delete`
- **Gameplay:** `game:start`, `game:action`
- **Auth, Stats & Friends:** `auth:register`, `auth:login`, `auth:updateFighterName`, `stats:get`, `friends:list`, `friends:add`, `friends:remove`
- **Diagnostics:** `latency:ping`

**Server → Client:**
- `room:update`, `room:playerJoined`, `room:playerLeft`, `room:listUpdate`, `matchmaking:matched`
- `deck:playerSelected`, `deck:playerReady`, `deck:allReady`
- `game:stateUpdate`
- `auth:verified`, `auth:expired`, `friends:statusUpdate`, `error`

## Tech Stack

| Component | Technology |
|---|---|
| Frontend | React 19, TypeScript 7, Vite 8 |
| Backend | Node.js, Express 5, Socket.IO 4.8, TypeScript 7 |
| Styling | Custom CSS |
| Testing | Node.js built-in test runner (`node --test` / `tsx --test`) |

## License

MIT
