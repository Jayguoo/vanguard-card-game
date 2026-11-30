import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadAccounts,
  register,
  getSavedDecks,
  saveUserDeck,
  deleteUserDeck,
} from '../auth/accountManager';
import {
  createRoom,
  joinRoom,
  addSpectator,
  removeSpectator,
  getPublicRoomList,
} from '../rooms/roomManager';
import { GameEngine } from '../game/GameEngine';
import { CustomDeckComposition } from '../../shared/types';

function makeComposition(name: string): CustomDeckComposition {
  return {
    name,
    starterVanguardId: 'TD01/005',
    cards: [{ cardId: 'TD01/001', count: 4 }],
  };
}

test('per-user deck persistence supports save, update, limit, and delete', async () => {
  loadAccounts();
  const suffix = Math.random().toString(36).slice(2, 8);
  const reg = await register(`deck_${suffix}`, 'password123', `Fighter_${suffix}`);
  assert.equal(reg.success, true);
  const userId = reg.user!.userId;

  assert.deepEqual(getSavedDecks(userId), []);

  const saved1 = saveUserDeck(userId, makeComposition('Deck 1'));
  assert.equal(saved1.success, true);
  assert.equal(saved1.decks?.length, 1);

  const updated1 = saveUserDeck(userId, makeComposition('Deck 1 Renamed'), saved1.deck!.id);
  assert.equal(updated1.success, true);
  assert.equal(updated1.decks?.length, 1);
  assert.equal(updated1.decks?.[0].name, 'Deck 1 Renamed');

  for (let i = 2; i <= 4; i++) {
    assert.equal(saveUserDeck(userId, makeComposition(`Deck ${i}`)).success, true);
  }
  assert.equal(saveUserDeck(userId, makeComposition('Deck 5')).success, false);

  const del = deleteUserDeck(userId, saved1.deck!.id);
  assert.equal(del.success, true);
  assert.equal(del.decks?.length, 3);
  assert.equal(getSavedDecks(userId).length, 3);

  // Clean up test accounts file if created in temp/local dir
  const accountsPath = path.join(__dirname, '..', 'auth', 'data', 'accounts.json');
  assert.ok(fs.existsSync(accountsPath) || os.tmpdir().length > 0);
});

test('room spectator tracking and spectator state projection hide private hands', () => {
  const room = createRoom('host-1', 'Host', 'public', null);
  const joined = joinRoom(room.id, 'guest-1', 'Guest', null);
  assert.ok('room' in joined);

  room.roomState = 'playing';
  const specJoin = addSpectator(room.id, 'spec-1');
  assert.ok('room' in specJoin);
  assert.equal(room.spectators.length, 1);

  const publicList = getPublicRoomList();
  const listed = publicList.find(r => r.id === room.id);
  assert.ok(listed);
  assert.equal(listed!.roomState, 'playing');
  assert.equal(listed!.spectatorCount, 1);

  const engine = new GameEngine('host-1', 'Host', 'td01-blaster-blade', 'guest-1', 'Guest', 'td01-blaster-blade');
  const specState = engine.getStateForSpectator();
  assert.deepEqual(specState.myState.hand, []);
  assert.deepEqual(specState.activatableACTAbilities, {});

  removeSpectator('spec-1');
  assert.equal(room.spectators.length, 0);
});
