# Contributing to Vanguard Card Game

## Branching Strategy (Git Flow)

```
main          ← production-ready releases
  └── dev     ← integration branch for active development
       └── feature/xyz   ← your feature work
       └── bugfix/xyz    ← bug fixes
```

### Workflow

1. **Create a feature branch** from `dev`:
   ```bash
   git checkout dev
   git pull origin dev
   git checkout -b feature/my-feature
   ```

2. **Do your work**, commit often with clear messages.

3. **Open a PR** targeting `dev` (never directly to `main`).

4. **After review & CI passes**, merge into `dev`.

5. **Releases**: `dev` is merged into `main` when ready for production.

## Commit Messages

Use [conventional commits](https://www.conventionalcommits.org/):

- `feat: add card draw animation`
- `fix: resolve combat damage calculation`
- `refactor: simplify socket event handling`
- `docs: update README setup instructions`
- `test: add unit tests for abilities`

## Development Setup

```bash
# Clone the repo
git clone https://github.com/Jayguoo/vanguard-card-game.git
cd vanguard-card-game

# Start the server
cd server && npm install && npm run dev

# Start the client (new terminal)
cd client && npm install && npm run dev
```

## Running Tests

```bash
cd server && npm test
cd client && npm test
```
