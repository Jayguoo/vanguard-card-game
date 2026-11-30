import express from 'express';
import { createServer } from 'http';
import { Server, Socket } from 'socket.io';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import {
  ClientToServerEvents,
  ServerToClientEvents,
  RoomResponse,
  DeckId,
  CustomDeckComposition,
  GameAction,
  ActionResult,
  AuthResponse,
} from '../shared/types';
import {
  createRoom,
  joinRoom,
  leaveRoom,
  getRoom,
  getRoomByPlayerId,
  getPlayer,
  toPublicRoom,
  getPublicRoomList,
  setPlayerDeck,
  setPlayerCustomDeck,
  setPlayerReady,
  areAllPlayersReady,
  addSpectator,
  removeSpectator,
  getRoomBySpectatorId,
} from './rooms/roomManager';
import { validateCustomDeck } from './game/deckBuilder';
import { GameEngine } from './game/GameEngine';
import {
  loadAccounts,
  register,
  login,
  verifyToken,
  getUser,
  toAuthUser,
  updateFighterName,
  getUserStats,
  recordGameResult,
  getUserIdForSocket,
  setOnline,
  setOffline,
  getSavedDecks,
  saveUserDeck,
  deleteUserDeck,
  addFriend,
  removeFriend,
  getFriendsList,
  getSocketIdsForUser,
} from './auth/accountManager';
import { RateLimiter } from './middleware/rateLimiter';
import { validateDeckShape, sanitizePlayerName } from './middleware/inputValidation';

const app = express();
const httpServer = createServer(app);

const ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3000',
  process.env.CLIENT_URL,
  process.env.RENDER_EXTERNAL_URL,
].filter(Boolean) as string[];

const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  cors: {
    origin: (origin, cb) => {
      // Allow same-origin requests (no origin header) and whitelisted origins
      if (!origin || ALLOWED_ORIGINS.includes(origin)) {
        cb(null, true);
      } else {
        cb(null, true); // Allow all in production since client is same-origin
      }
    },
    methods: ['GET', 'POST'],
  },
});

app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

type FileMtime = {
  path: string;
  mtimeMs: number;
};

function findLatestFile(targetPath: string, extensions?: Set<string>): FileMtime | null {
  if (!fs.existsSync(targetPath)) return null;

  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    if (extensions && !extensions.has(path.extname(targetPath).toLowerCase())) return null;
    return { path: targetPath, mtimeMs: stat.mtimeMs };
  }

  if (!stat.isDirectory()) return null;

  let latest: FileMtime | null = null;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const child = findLatestFile(path.join(targetPath, entry.name), extensions);
    if (child && (!latest || child.mtimeMs > latest.mtimeMs)) {
      latest = child;
    }
  }
  return latest;
}

function getRepoRoot(): string {
  const compiledRoot = path.resolve(__dirname, '..', '..', '..');
  if (fs.existsSync(path.join(compiledRoot, 'client'))) return compiledRoot;
  return path.resolve(__dirname, '..');
}

function getStaleLocalClientBuildMessage(clientBuildPath: string): string | null {
  const repoRoot = getRepoRoot();
  const localClientDist = path.join(repoRoot, 'client', 'dist');

  try {
    if (fs.realpathSync(clientBuildPath).toLowerCase() !== fs.realpathSync(localClientDist).toLowerCase()) {
      return null;
    }
  } catch {
    return null;
  }

  const latestSource = findLatestFile(path.join(repoRoot, 'client', 'src'), new Set(['.ts', '.tsx', '.css']));
  const latestBundle = findLatestFile(path.join(clientBuildPath, 'assets'), new Set(['.js']));
  if (!latestSource || !latestBundle) return null;

  if (latestSource.mtimeMs <= latestBundle.mtimeMs + 2000) return null;

  return [
    'Local client build is stale.',
    `Newest source: ${latestSource.path}`,
    `Newest bundle: ${latestBundle.path}`,
    'Rebuild client/dist before launching the compiled server.',
  ].join('\n');
}

// Serve client static files in production
const clientBuildPath = path.join(__dirname, '..', 'client-dist');
const staleLocalClientBuildMessage = getStaleLocalClientBuildMessage(clientBuildPath);
if (staleLocalClientBuildMessage) {
  console.error(staleLocalClientBuildMessage);
}

app.use((req, res, next) => {
  if (!staleLocalClientBuildMessage || req.path === '/health' || req.path.startsWith('/socket.io')) {
    return next();
  }
  res.status(503).type('text/plain').send(staleLocalClientBuildMessage);
});

app.use(express.static(clientBuildPath));
app.get('/{*splat}', (_req, res, next) => {
  // Only serve index.html for non-API/non-socket routes
  if (_req.path.startsWith('/socket.io') || _req.path === '/health') {
    return next();
  }
  res.sendFile(path.join(clientBuildPath, 'index.html'));
});

// Store game engines per room
const gameEngines = new Map<string, GameEngine>();

// Rate limiter
const rateLimiter = new RateLimiter();
rateLimiter.addRule('game:action', 30, 1000);
rateLimiter.addRule('room:create', 3, 60000);
rateLimiter.addRule('room:join', 5, 60000);
rateLimiter.addRule('room:list', 10, 10000);

// Quick-matchmaking queue
interface MatchmakingEntry {
  socketId: string;
  playerName: string;
}
const matchmakingQueue: MatchmakingEntry[] = [];

function removeFromMatchmaking(socketId: string): void {
  const idx = matchmakingQueue.findIndex(e => e.socketId === socketId);
  if (idx >= 0) matchmakingQueue.splice(idx, 1);
}
rateLimiter.addRule('auth:register', 3, 60000);
rateLimiter.addRule('auth:login', 5, 60000);
rateLimiter.addRule('deck:submitCustom', 5, 10000);
rateLimiter.addRule('friends:add', 5, 60000);
rateLimiter.addRule('latency:ping', 5, 1000);
setInterval(() => rateLimiter.cleanup(), 5 * 60 * 1000);

// Load accounts from disk
loadAccounts();

// Optional auth middleware — doesn't block unauthenticated connections
io.use((socket, next) => {
  const token = socket.handshake.auth?.token as string | undefined;
  if (token) {
    const payload = verifyToken(token);
    if (payload) {
      socket.data.userId = payload.userId;
    }
  }
  next();
});

// ============================================
// SOCKET.IO EVENT HANDLERS
// ============================================

io.on('connection', (socket: Socket<ClientToServerEvents, ServerToClientEvents>) => {
  console.log(`Player connected: ${socket.id}`);

  // If authenticated via token, mark online and confirm to client
  const hadToken = !!socket.handshake.auth?.token;
  if (socket.data.userId) {
    const user = getUser(socket.data.userId);
    if (user) {
      setOnline(socket.data.userId, socket.id);
      notifyFriendsOfStatus(socket.data.userId, true);
      socket.emit('auth:verified', toAuthUser(user));
    } else {
      // User was deleted but token still valid
      socket.data.userId = undefined;
      if (hadToken) socket.emit('auth:expired');
    }
  } else if (hadToken) {
    // Token was provided but invalid/expired
    socket.emit('auth:expired');
  }

  // ----------------------------------------
  // ROOM MANAGEMENT
  // ----------------------------------------

  socket.on('room:create', (playerName, options, callback) => {
    if (!rateLimiter.check(socket.id, 'room:create')) {
      callback({ success: false, error: 'Too many requests' }); return;
    }
    try {
      // Use account fighter name if authenticated
      const uid = socket.data.userId as string | undefined;
      const accountUser = uid ? getUser(uid) : null;
      const name = accountUser ? accountUser.fighterName : sanitizePlayerName(playerName);
      const room = createRoom(socket.id, name, options.visibility, options.password ?? null);
      socket.join(room.id);

      callback({
        success: true,
        room: toPublicRoom(room),
        playerId: socket.id,
      });

      // Broadcast updated room list so browsers see the new public room
      io.emit('room:listUpdate', getPublicRoomList());

      console.log(`Room created: ${room.id} by ${playerName} (${options.visibility})`);
    } catch (error) {
      callback({ success: false, error: 'Failed to create room' });
    }
  });

  socket.on('room:join', (roomId, playerName, password, callback) => {
    if (!rateLimiter.check(socket.id, 'room:join')) {
      callback({ success: false, error: 'Too many requests' }); return;
    }
    try {
      // Use account fighter name if authenticated
      const uid = socket.data.userId as string | undefined;
      const accountUser = uid ? getUser(uid) : null;
      const name = accountUser ? accountUser.fighterName : sanitizePlayerName(playerName);
      const result = joinRoom(roomId, socket.id, name, password);

      if ('error' in result) {
        callback({ success: false, error: result.error });
        return;
      }

      const { room, player } = result;
      socket.join(room.id);

      // Notify other players
      socket.to(room.id).emit('room:playerJoined', {
        id: player.id,
        name: player.name,
        deckId: null,
        customDeck: null,
        isHost: false,
        isConnected: true,
        isReady: false,
      });

      // Send updated room to all
      io.to(room.id).emit('room:update', toPublicRoom(room));

      // Broadcast updated room list (room may now be full)
      io.emit('room:listUpdate', getPublicRoomList());

      callback({
        success: true,
        room: toPublicRoom(room),
        playerId: socket.id,
      });
    } catch (error) {
      callback({ success: false, error: 'Failed to join room' });
    }
  });

  socket.on('room:leave', () => {
    handlePlayerLeave(socket);
  });

  socket.on('room:list', (callback) => {
    if (!rateLimiter.check(socket.id, 'room:list')) { callback([]); return; }
    callback(getPublicRoomList());
  });

  socket.on('room:spectate', (roomId, callback) => {
    try {
      removeFromMatchmaking(socket.id);
      const res = addSpectator(roomId, socket.id);
      if ('error' in res) {
        callback({ success: false, error: res.error });
        return;
      }

      const { room } = res;
      socket.join(room.id);
      io.to(room.id).emit('room:update', toPublicRoom(room));
      io.emit('room:listUpdate', getPublicRoomList());

      callback({
        success: true,
        room: toPublicRoom(room),
        playerId: socket.id,
        isSpectator: true,
      });

      const engine = gameEngines.get(room.id);
      if (engine && room.roomState === 'playing') {
        socket.emit('game:stateUpdate', engine.getStateForSpectator());
      }
    } catch {
      callback({ success: false, error: 'Failed to spectate room' });
    }
  });

  // ----------------------------------------
  // MATCHMAKING
  // ----------------------------------------

  socket.on('matchmaking:join', (playerName, callback) => {
    const safeName = (playerName || '').trim().replace(/[<>&"'\/\\]/g, '').slice(0, 20);
    if (!safeName) {
      callback({ success: false, error: 'Player name is required' });
      return;
    }

    if (getRoomByPlayerId(socket.id) || getRoomBySpectatorId(socket.id)) {
      callback({ success: false, error: 'Already in a room' });
      return;
    }

    // Remove self if already queued
    removeFromMatchmaking(socket.id);

    // Pair with the oldest waiting player whose socket is still connected
    while (matchmakingQueue.length > 0) {
      const opponent = matchmakingQueue.shift()!;
      const oppSocket = io.sockets.sockets.get(opponent.socketId);
      if (!oppSocket || !oppSocket.connected || getRoomByPlayerId(opponent.socketId)) {
        continue;
      }

      const room = createRoom(opponent.socketId, opponent.playerName, 'public', null);
      oppSocket.join(room.id);

      const joinName = safeName.toLowerCase() === opponent.playerName.toLowerCase()
        ? `${safeName} (2)`.slice(0, 20)
        : safeName;

      const joined = joinRoom(room.id, socket.id, joinName, null);
      if ('error' in joined) {
        // Fallback: leave opponent room? Shouldn't happen on fresh room
        callback({ success: false, error: joined.error });
        return;
      }

      socket.join(room.id);
      const publicRoom = toPublicRoom(room);
      io.to(room.id).emit('room:update', publicRoom);
      io.emit('room:listUpdate', getPublicRoomList());

      oppSocket.emit('matchmaking:matched', { room: publicRoom, playerId: opponent.socketId });
      callback({
        success: true,
        matched: true,
        room: publicRoom,
        playerId: socket.id,
      });
      return;
    }

    matchmakingQueue.push({ socketId: socket.id, playerName: safeName });
    callback({ success: true, matched: false, queued: true });
  });

  socket.on('matchmaking:leave', (callback) => {
    removeFromMatchmaking(socket.id);
    if (callback) callback();
  });

  // ----------------------------------------
  // SAVED DECKS (PER USER)
  // ----------------------------------------

  socket.on('decks:list', (callback) => {
    const uid = socket.data.userId as string | undefined;
    if (!uid) {
      callback([]);
      return;
    }
    callback(getSavedDecks(uid));
  });

  socket.on('decks:save', (composition, existingId, callback) => {
    const uid = socket.data.userId as string | undefined;
    if (!uid) {
      callback({ success: false, error: 'Must be signed in to save decks to account' });
      return;
    }
    const validationError = validateCustomDeck(composition);
    if (validationError) {
      callback({ success: false, error: validationError });
      return;
    }
    callback(saveUserDeck(uid, composition, existingId));
  });

  socket.on('decks:delete', (deckId, callback) => {
    const uid = socket.data.userId as string | undefined;
    if (!uid) {
      callback({ success: false, error: 'Must be signed in to delete account decks' });
      return;
    }
    callback(deleteUserDeck(uid, deckId));
  });

  // ----------------------------------------
  // AUTH
  // ----------------------------------------

  socket.on('auth:register', async (username, password, fighterName, callback) => {
    if (!rateLimiter.check(socket.id, 'auth:register')) {
      callback({ success: false, error: 'Too many requests' }); return;
    }
    const result = await register(username, password, fighterName);
    if (result.success && result.user) {
      socket.data.userId = result.user.userId;
      setOnline(result.user.userId, socket.id);
    }
    callback(result);
  });

  socket.on('auth:login', async (username, password, callback) => {
    if (!rateLimiter.check(socket.id, 'auth:login')) {
      callback({ success: false, error: 'Too many requests' }); return;
    }
    const result = await login(username, password);
    if (result.success && result.user) {
      socket.data.userId = result.user.userId;
      setOnline(result.user.userId, socket.id);
    }
    callback(result);
  });

  socket.on('auth:updateFighterName', (fighterName, callback) => {
    const uid = socket.data.userId as string | undefined;
    if (!uid) { callback({ success: false, error: 'Not authenticated' }); return; }
    const success = updateFighterName(uid, fighterName);
    callback({ success, error: success ? undefined : 'Failed to update' });
  });

  // ----------------------------------------
  // STATS
  // ----------------------------------------

  socket.on('stats:get', (callback) => {
    const uid = socket.data.userId as string | undefined;
    if (!uid) { callback(null); return; }
    callback(getUserStats(uid));
  });

  // ----------------------------------------
  // FRIENDS
  // ----------------------------------------

  socket.on('friends:list', (callback) => {
    const uid = socket.data.userId as string | undefined;
    if (!uid) { callback([]); return; }
    callback(getFriendsList(uid));
  });

  socket.on('friends:add', (username, callback) => {
    if (!rateLimiter.check(socket.id, 'friends:add')) {
      callback({ success: false, error: 'Too many requests' }); return;
    }
    const uid = socket.data.userId as string | undefined;
    if (!uid) { callback({ success: false, error: 'Not authenticated' }); return; }
    callback(addFriend(uid, username));
  });

  socket.on('friends:remove', (friendUserId, callback) => {
    const uid = socket.data.userId as string | undefined;
    if (!uid) { callback({ success: false, error: 'Not authenticated' }); return; }
    callback(removeFriend(uid, friendUserId));
  });

  // ----------------------------------------
  // DECK SELECTION
  // ----------------------------------------

  socket.on('deck:select', (deckId: DeckId) => {
    const room = getRoomByPlayerId(socket.id);
    if (!room || (room.roomState !== 'deck-select' && room.roomState !== 'waiting')) {
      socket.emit('error', 'Cannot select deck now');
      return;
    }

    const success = setPlayerDeck(room, socket.id, deckId);
    if (!success) {
      socket.emit('error', 'Deck already selected by another player');
      return;
    }

    io.to(room.id).emit('deck:playerSelected', socket.id, deckId);
    io.to(room.id).emit('room:update', toPublicRoom(room));
  });

  socket.on('deck:submitCustom', (deck: CustomDeckComposition, callback: (response: { success: boolean; error?: string }) => void) => {
    if (!rateLimiter.check(socket.id, 'deck:submitCustom')) {
      callback({ success: false, error: 'Too many requests' }); return;
    }

    // Type/shape validation before game rules
    const shapeError = validateDeckShape(deck);
    if (shapeError) {
      callback({ success: false, error: shapeError }); return;
    }

    const room = getRoomByPlayerId(socket.id);
    if (!room || (room.roomState !== 'deck-select' && room.roomState !== 'waiting')) {
      callback({ success: false, error: 'Cannot submit deck now' });
      return;
    }

    const validationError = validateCustomDeck(deck);
    if (validationError) {
      callback({ success: false, error: validationError });
      return;
    }

    const success = setPlayerCustomDeck(room, socket.id, deck);
    if (!success) {
      callback({ success: false, error: 'Failed to set custom deck' });
      return;
    }

    io.to(room.id).emit('deck:playerSelected', socket.id, 'custom');
    io.to(room.id).emit('room:update', toPublicRoom(room));
    callback({ success: true });
  });

  socket.on('deck:ready', () => {
    const room = getRoomByPlayerId(socket.id);
    if (!room || room.roomState !== 'deck-select') {
      socket.emit('error', 'Cannot ready up now');
      return;
    }

    const success = setPlayerReady(room, socket.id);
    if (!success) {
      socket.emit('error', 'Select a deck first');
      return;
    }

    io.to(room.id).emit('deck:playerReady', socket.id);
    io.to(room.id).emit('room:update', toPublicRoom(room));

    // Check if both players are ready
    if (areAllPlayersReady(room)) {
      io.to(room.id).emit('deck:allReady');
    }
  });

  // ----------------------------------------
  // GAME START
  // ----------------------------------------

  socket.on('game:start', () => {
    const room = getRoomByPlayerId(socket.id);
    if (!room) {
      socket.emit('error', 'Not in a room');
      return;
    }

    const player = getPlayer(room, socket.id);
    if (!player?.isHost) {
      socket.emit('error', 'Only the host can start the game');
      return;
    }

    if (!areAllPlayersReady(room)) {
      socket.emit('error', 'Not all players are ready');
      return;
    }

    if (room.roomState !== 'deck-select') {
      socket.emit('error', 'Cannot start game now');
      return;
    }

    // Create the game engine
    const p1 = room.players[0];
    const p2 = room.players[1];

    try {
      const p1Deck = p1.customDeck ?? p1.deckId!;
      const p2Deck = p2.customDeck ?? p2.deckId!;
      const engine = new GameEngine(
        p1.id, p1.name, p1Deck,
        p2.id, p2.name, p2Deck,
      );

      gameEngines.set(room.id, engine);
      room.roomState = 'playing';

      // Notify clients that room state changed to 'playing'
      io.to(room.id).emit('room:update', toPublicRoom(room));

      // Send initial state to each player (game starts at RPS phase)
      broadcastGameState(room.id, engine);

      console.log(`Game started in room ${room.id}`);
    } catch (err: any) {
      console.error('Failed to create game:', err);
      socket.emit('error', 'Failed to start game');
    }
  });

  // ----------------------------------------
  // GAME ACTIONS
  // ----------------------------------------

  socket.on('game:action', (action: GameAction, callback: (result: ActionResult) => void) => {
    if (!rateLimiter.check(socket.id, 'game:action')) {
      callback({ success: false, error: 'Too many requests' }); return;
    }
    const room = getRoomByPlayerId(socket.id);
    if (!room || room.roomState !== 'playing') {
      callback({ success: false, error: 'Game not in progress' });
      return;
    }

    const engine = gameEngines.get(room.id);
    if (!engine) {
      callback({ success: false, error: 'Game engine not found' });
      return;
    }

    const result = engine.handleAction(socket.id, action);
    callback(result);

    if (result.success) {
      broadcastGameState(room.id, engine);

      // Auto-advance from RPS result after a brief delay
      if (engine.getPhase() === 'setup-rps-result') {
        const roomId = room.id;
        setTimeout(() => {
          const eng = gameEngines.get(roomId);
          if (eng && eng.getPhase() === 'setup-rps-result') {
            eng.advanceFromRPSResult();
            broadcastGameState(roomId, eng);
            scheduleTurnTimer(roomId, eng);
          }
        }, 2500);
      }

      // Auto-resolve non-trigger drive/damage check after a reveal pause
      scheduleRevealResolve(room.id, engine);

      // Schedule turn timer for the active timed player
      scheduleTurnTimer(room.id, engine);

      // Check for game over
      handleGameOverIfNeeded(room.id, engine);
    }
  });

  // ----------------------------------------
  // LATENCY PING
  // ----------------------------------------

  socket.on('latency:ping', (timestamp, callback) => {
    if (!rateLimiter.check(socket.id, 'latency:ping')) return;
    callback(timestamp);
  });

  // ----------------------------------------
  // DISCONNECTION
  // ----------------------------------------

  socket.on('disconnect', () => {
    console.log(`Player disconnected: ${socket.id}`);
    rateLimiter.clearSocket(socket.id);
    removeFromMatchmaking(socket.id);

    // Track offline status for authenticated users
    const uid = socket.data.userId as string | undefined;
    if (uid) {
      const fullyOffline = setOffline(socket.id);
      if (fullyOffline) {
        notifyFriendsOfStatus(uid, false);
      }
    }

    handlePlayerLeave(socket);
  });
});

/**
 * Notify a user's friends about their online/offline status.
 */
function notifyFriendsOfStatus(userId: string, isOnline: boolean): void {
  const friends = getFriendsList(userId);
  for (const friend of friends) {
    const friendSocketIds = getSocketIdsForUser(friend.userId);
    if (friendSocketIds) {
      for (const sid of friendSocketIds) {
        io.to(sid).emit('friends:statusUpdate', userId, isOnline);
      }
    }
  }
}

/**
 * Broadcast game state to each player with their personalized view.
 */
function broadcastGameState(roomId: string, engine: GameEngine): void {
  for (const playerId of engine.getPlayerIds()) {
    const state = engine.getStateForPlayer(playerId);
    io.to(playerId).emit('game:stateUpdate', state);
  }
  const room = getRoom(roomId);
  if (room && room.spectators.length > 0) {
    const specState = engine.getStateForSpectator();
    for (const sid of room.spectators) {
      io.to(sid).emit('game:stateUpdate', specState);
    }
  }
}

/** Pending reveal timers per room (to prevent duplicates). */
const pendingRevealTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Pending turn countdown timers per room. */
const pendingTurnTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearRoomTimers(roomId: string): void {
  const reveal = pendingRevealTimers.get(roomId);
  if (reveal) clearTimeout(reveal);
  pendingRevealTimers.delete(roomId);

  const turn = pendingTurnTimers.get(roomId);
  if (turn) clearTimeout(turn);
  pendingTurnTimers.delete(roomId);
}

function handleGameOverIfNeeded(roomId: string, engine: GameEngine): void {
  if (!engine.isGameOver()) return;
  clearRoomTimers(roomId);
  const room = getRoom(roomId);
  if (room) {
    room.roomState = 'finished';
    io.to(room.id).emit('room:update', toPublicRoom(room));
    const winnerId = engine.getWinner();
    for (const pid of engine.getPlayerIds()) {
      const puid = getUserIdForSocket(pid);
      if (puid) recordGameResult(puid, pid === winnerId);
    }
    gameEngines.delete(room.id);
  }
}

function scheduleTurnTimer(roomId: string, engine: GameEngine): void {
  const existing = pendingTurnTimers.get(roomId);
  if (existing) clearTimeout(existing);
  pendingTurnTimers.delete(roomId);

  if (engine.isGameOver()) return;
  const deadline = engine.getTurnDeadline();
  if (deadline === null) return;

  const delayMs = Math.max(0, deadline - Date.now());
  const timer = setTimeout(() => {
    pendingTurnTimers.delete(roomId);
    const eng = gameEngines.get(roomId);
    if (!eng || eng.isGameOver()) return;

    const result = eng.handleTimeout();
    if (result.success) {
      broadcastGameState(roomId, eng);
      scheduleRevealResolve(roomId, eng);
      scheduleTurnTimer(roomId, eng);
      handleGameOverIfNeeded(roomId, eng);
    }
  }, delayMs);

  pendingTurnTimers.set(roomId, timer);
}

/**
 * If the engine has a non-trigger card in triggerZone during a check phase,
 * schedule a delayed resolution so the client can display the card reveal.
 */
function scheduleRevealResolve(roomId: string, engine: GameEngine): void {
  // Clear any existing timer for this room
  const existing = pendingRevealTimers.get(roomId);
  if (existing) clearTimeout(existing);
  pendingRevealTimers.delete(roomId);

  if (!engine.hasPendingReveal()) return;

  const timer = setTimeout(() => {
    pendingRevealTimers.delete(roomId);
    const eng = gameEngines.get(roomId);
    if (!eng || !eng.hasPendingReveal()) return;

    eng.resolveNonTriggerReveal();
    broadcastGameState(roomId, eng);

    // If the resolve led to another reveal (e.g. twin drive, multi-damage), chain it
    scheduleRevealResolve(roomId, eng);
    scheduleTurnTimer(roomId, eng);
    handleGameOverIfNeeded(roomId, eng);
  }, 1500);

  pendingRevealTimers.set(roomId, timer);
}


/**
 * Handle player leaving.
 */
function handlePlayerLeave(socket: Socket): void {
  const specRoom = removeSpectator(socket.id);
  if (specRoom) {
    socket.leave(specRoom.id);
    io.to(specRoom.id).emit('room:update', toPublicRoom(specRoom));
    io.emit('room:listUpdate', getPublicRoomList());
    return;
  }

  const room = getRoomByPlayerId(socket.id);
  const result = leaveRoom(socket.id);

  if (result) {
    const { room: updatedRoom, wasHost } = result;
    socket.leave(updatedRoom.id);

    io.to(updatedRoom.id).emit('room:playerLeft', socket.id);
    io.to(updatedRoom.id).emit('room:update', toPublicRoom(updatedRoom));

    if (updatedRoom.roomState === 'playing' && updatedRoom.players.length < 2) {
      updatedRoom.roomState = 'finished';
      if (updatedRoom.players.length === 1) {
        // The remaining player wins by forfeit
        const engine = gameEngines.get(updatedRoom.id);
        if (engine) {
          const state = engine.getStateForPlayer(updatedRoom.players[0].id);
          io.to(updatedRoom.id).emit('game:stateUpdate', {
            ...state,
            winner: updatedRoom.players[0].id,
            phase: 'game-over',
          });
        }
        // Record stats for forfeit
        const winnerUid = getUserIdForSocket(updatedRoom.players[0].id);
        const loserUid = getUserIdForSocket(socket.id);
        if (winnerUid) recordGameResult(winnerUid, true);
        if (loserUid) recordGameResult(loserUid, false);
      }
      clearRoomTimers(updatedRoom.id);
      gameEngines.delete(updatedRoom.id);
    }

    // Broadcast updated room list (room may now be available again)
    io.emit('room:listUpdate', getPublicRoomList());
  } else if (room) {
    // Room was deleted (empty)
    clearRoomTimers(room.id);
    gameEngines.delete(room.id);
    io.emit('room:listUpdate', getPublicRoomList());
  }
}

// ============================================
// START SERVER
// ============================================

const PORT = process.env.PORT || 3001;

httpServer.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════╗
║   Cardfight!! Vanguard Server Running      ║
║   Port: ${PORT}                               ║
║   Health: http://localhost:${PORT}/health      ║
╚════════════════════════════════════════════╝
  `);
});
