import React, { useEffect, useState } from 'react';
import { GamePhase, TurnTimerState } from '../../shared/types';
import './PhaseBar.css';

interface PhaseBarProps {
  phase: GamePhase;
  isMyTurn: boolean;
  turnPlayerName: string;
  turnNumber: number;
  turnTimer?: TurnTimerState;
  myPlayerId?: string;
}

type DisplayPhase = 'Stand' | 'Draw' | 'Ride' | 'Main' | 'Battle' | 'End';

function mapToDisplayPhase(phase: GamePhase): DisplayPhase | null {
  if (phase.startsWith('setup')) return null;
  if (phase === 'game-over') return null;
  if (phase === 'stand-phase') return 'Stand';
  if (phase === 'draw-phase') return 'Draw';
  if (phase === 'ride-phase') return 'Ride';
  if (phase === 'main-phase') return 'Main';
  if (phase.startsWith('battle')) return 'Battle';
  if (phase === 'end-phase') return 'End';
  if (phase === 'ability-pending') return 'Main'; // Abilities mostly fire during or near main phase
  return null;
}

function formatTimer(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const PhaseBar: React.FC<PhaseBarProps> = ({
  phase,
  isMyTurn,
  turnPlayerName,
  turnNumber,
  turnTimer,
  myPlayerId,
}) => {
  const currentDisplay = mapToDisplayPhase(phase);
  const isSetup = phase.startsWith('setup');
  const isGameOver = phase === 'game-over';
  const phaseLabel = isSetup ? 'Setup' : isGameOver ? 'Game Over' : currentDisplay ?? 'Stand';

  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!turnTimer?.activePlayerId || turnTimer.durationMs <= 0) {
      setSecondsLeft(null);
      return;
    }

    const deadline = Date.now() + turnTimer.remainingMs;
    const update = () => {
      const remaining = Math.max(0, deadline - Date.now());
      setSecondsLeft(Math.ceil(remaining / 1000));
    };

    update();
    const interval = setInterval(update, 250);
    return () => clearInterval(interval);
  }, [turnTimer?.activePlayerId, turnTimer?.remainingMs, turnTimer?.durationMs]);

  const isMyTimer = Boolean(turnTimer?.activePlayerId && myPlayerId && turnTimer.activePlayerId === myPlayerId);
  const isUrgent = secondsLeft !== null && secondsLeft <= 15;

  return (
    <div className={`phase-bar ${isMyTurn ? 'phase-bar--my-turn' : 'phase-bar--opp-turn'}`}>
      <div className="phase-bar__turn-indicator">
        <span className="phase-bar__turn-name">
          {isMyTurn ? 'Your Turn' : `${turnPlayerName}'s Turn`}
        </span>
        <strong className="phase-bar__turn-number">{turnNumber}</strong>
        {secondsLeft !== null && (
          <span
            className={[
              'phase-bar__timer',
              isMyTimer ? 'phase-bar__timer--mine' : 'phase-bar__timer--opp',
              isUrgent ? 'phase-bar__timer--urgent' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-label={isMyTimer ? `Your timer: ${secondsLeft}s remaining` : `Opponent timer: ${secondsLeft}s remaining`}
          >
            {formatTimer(secondsLeft)}
          </span>
        )}
      </div>
      <div className="phase-bar__current-phase">{phaseLabel}</div>
      <div className="phase-bar__phase-line" aria-hidden="true" />
    </div>
  );
};
