import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine } from '../game/GameEngine';
import { VanguardGameState } from '../../shared/types';

function startTurnOne(engine: GameEngine): string {
  assert.equal(engine.handleAction('p1', { type: 'setup:rpsChoice', choice: 'rock' }).success, true);
  assert.equal(engine.handleAction('p2', { type: 'setup:rpsChoice', choice: 'scissors' }).success, true);
  engine.advanceFromRPSResult();
  if (engine.getPhase() === 'setup-choose-vanguard') {
    assert.equal(engine.handleAction('p1', { type: 'setup:confirmStartingVanguard' }).success, true);
    assert.equal(engine.handleAction('p2', { type: 'setup:confirmStartingVanguard' }).success, true);
  }
  if (engine.getPhase() === 'setup-mulligan') {
    assert.equal(engine.handleAction('p1', { type: 'setup:submitMulligan', cardIds: [] }).success, true);
    assert.equal(engine.handleAction('p2', { type: 'setup:submitMulligan', cardIds: [] }).success, true);
  }
  return engine.getStateForPlayer('p1').turnPlayerId;
}

test('turn timer stays inactive during setup and activates on turn 1', () => {
  const engine = new GameEngine('p1', 'Player 1', 'td01-blaster-blade', 'p2', 'Player 2', 'td01-blaster-blade', {
    turnDurationMs: 1000,
    responseDurationMs: 500,
  });

  const setupTimer = engine.getStateForPlayer('p1').turnTimer;
  assert.equal(setupTimer.activePlayerId, null);
  assert.equal(engine.getTurnDeadline(), null);

  const firstPlayer = startTurnOne(engine);
  const activeTimer = engine.getStateForPlayer('p1').turnTimer;
  assert.equal(activeTimer.activePlayerId, firstPlayer);
  assert.equal(activeTimer.durationMs, 1000);
  assert.ok(activeTimer.remainingMs > 0 && activeTimer.remainingMs <= 1000);
});

test('expiring the turn timer auto-passes the turn to the opponent', () => {
  const engine = new GameEngine('p1', 'Player 1', 'td01-blaster-blade', 'p2', 'Player 2', 'td01-blaster-blade', {
    turnDurationMs: 1000,
    responseDurationMs: 500,
  });

  const firstPlayer = startTurnOne(engine);
  const secondPlayer = firstPlayer === 'p1' ? 'p2' : 'p1';
  const deadline = engine.getTurnDeadline()!;
  assert.ok(deadline > 0);

  // Before deadline: timeout is rejected
  assert.equal(engine.handleTimeout(deadline - 10).success, false);

  // At deadline: auto-passes turn to opponent
  assert.equal(engine.handleTimeout(deadline + 10).success, true);

  const nextState = engine.getStateForPlayer('p1');
  assert.equal(nextState.turnPlayerId, secondPlayer);
  assert.equal(nextState.turnNumber, 2);
  assert.equal(nextState.turnTimer.activePlayerId, secondPlayer);
});

test('battle guard step switches the active timer to the defender and auto-no-guards on timeout', () => {
  const engine = new GameEngine('p1', 'Player 1', 'td01-blaster-blade', 'p2', 'Player 2', 'td01-blaster-blade', {
    turnDurationMs: 1000,
    responseDurationMs: 500,
  });

  const firstPlayer = startTurnOne(engine);
  const defender = firstPlayer === 'p1' ? 'p2' : 'p1';
  const internals = engine as unknown as { state: VanguardGameState; syncTimer: (now?: number) => void };

  // Advance to a battle-guard-step where defender must respond
  internals.state.turnNumber = 2;
  internals.state.players[firstPlayer].isFirstTurn = false;
  internals.state.phase = 'battle-phase';
  const attackerVg = internals.state.players[firstPlayer].vanguardCircle!;
  const defenderVg = internals.state.players[defender].vanguardCircle!;

  assert.equal(
    engine.handleAction(firstPlayer, {
      type: 'attack:declare',
      attackerPosition: 'vanguard',
      targetPosition: 'vanguard',
    }).success,
    true,
  );

  // If boost step opened, decline boost to enter guard step
  if (engine.getPhase() === 'battle-boost-step') {
    assert.equal(engine.handleAction(firstPlayer, { type: 'boost:decline' }).success, true);
  }

  assert.equal(engine.getPhase(), 'battle-guard-step');
  assert.ok(attackerVg && defenderVg);

  const guardTimer = engine.getStateForPlayer(defender).turnTimer;
  assert.equal(guardTimer.activePlayerId, defender);
  assert.equal(guardTimer.durationMs, 500);

  const guardDeadline = engine.getTurnDeadline()!;
  assert.equal(engine.handleTimeout(guardDeadline + 10).success, true);
  assert.notEqual(engine.getPhase(), 'battle-guard-step');
});
