import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine } from '../game/GameEngine';
import { GameAction, VanguardGameState } from '../../shared/types';

test('malformed actions return failure without throwing in the error handler', t => {
  t.mock.method(console, 'error', () => {});
  const engine = new GameEngine('p1', 'Player 1', 'td01-blaster-blade', 'p2', 'Player 2', 'td01-blaster-blade');
  for (const action of [null, undefined]) {
    assert.equal(engine.handleAction('p1', action as unknown as GameAction).success, false);
    assert.equal(engine.getPhase(), 'setup-rps');
  }
});

test('an action that throws mid-mutation leaves the game state untouched', t => {
  const log = t.mock.method(console, 'error', () => {});
  const engine = new GameEngine('p1', 'Player 1', 'td01-blaster-blade', 'p2', 'Player 2', 'td01-blaster-blade');
  const internals = engine as unknown as { state: VanguardGameState; processAction: () => unknown };
  const before = JSON.stringify(internals.state);

  internals.processAction = () => {
    internals.state.players.p1.hand = [];
    internals.state.phase = 'battle-phase';
    throw new Error('boom');
  };

  const result = engine.handleAction('p1', { type: 'phase:endPhase' });
  assert.deepEqual(result, { success: false, error: 'boom' });
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(log.mock.calls[0].arguments[1], { playerId: 'p1', actionType: 'phase:endPhase', phase: 'setup-rps' });
  assert.equal(JSON.stringify((engine as unknown as { state: VanguardGameState }).state), before);
});
