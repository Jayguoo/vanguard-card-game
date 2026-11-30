import { useState, useCallback, useEffect } from 'react';
import { CustomDeckComposition, SavedDeck } from '../shared/types';

export type { SavedDeck };

const STORAGE_KEY = 'vanguard-custom-decks';
export const MAX_CUSTOM_DECKS = 4;

function loadLocalDecks(): SavedDeck[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function persistLocalDecks(decks: SavedDeck[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(decks));
}

export interface ServerDeckSync {
  isLoggedIn: boolean;
  isConnected: boolean;
  listUserDecks: () => Promise<SavedDeck[]>;
  saveUserDeck: (
    composition: CustomDeckComposition,
    existingId?: string,
  ) => Promise<{ success: boolean; deck?: SavedDeck; decks?: SavedDeck[]; error?: string }>;
  deleteUserDeck: (
    deckId: string,
  ) => Promise<{ success: boolean; decks?: SavedDeck[]; error?: string }>;
}

export function useSavedDecks(serverSync?: ServerDeckSync) {
  const isAccountMode = Boolean(serverSync?.isLoggedIn && serverSync?.isConnected);
  const [savedDecks, setSavedDecks] = useState<SavedDeck[]>(loadLocalDecks);

  useEffect(() => {
    if (!serverSync?.isLoggedIn) {
      setSavedDecks(loadLocalDecks());
      return;
    }
    if (!serverSync.isConnected) return;

    let cancelled = false;
    serverSync.listUserDecks().then(decks => {
      if (!cancelled) {
        setSavedDecks(decks);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [serverSync?.isLoggedIn, serverSync?.isConnected, serverSync?.listUserDecks]);

  const saveDeck = useCallback(
    (composition: CustomDeckComposition, existingId?: string): SavedDeck | null => {
      const id = existingId ?? `deck-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const deck: SavedDeck = {
        id,
        name: composition.name,
        createdAt: Date.now(),
        composition,
      };

      let blocked = false;
      setSavedDecks(prev => {
        const idx = prev.findIndex(d => d.id === id);
        if (idx < 0 && prev.length >= MAX_CUSTOM_DECKS) {
          blocked = true;
          return prev;
        }
        const next = idx >= 0
          ? prev.map(d => (d.id === id ? deck : d))
          : [...prev, deck];
        if (!isAccountMode) {
          persistLocalDecks(next);
        }
        return next;
      });

      if (blocked) return null;

      if (isAccountMode && serverSync) {
        serverSync.saveUserDeck(composition, existingId).then(res => {
          if (res.success && res.decks) {
            setSavedDecks(res.decks);
          }
        });
      }

      return deck;
    },
    [isAccountMode, serverSync?.saveUserDeck],
  );

  const deleteDeck = useCallback(
    (id: string) => {
      setSavedDecks(prev => {
        const next = prev.filter(d => d.id !== id);
        if (!isAccountMode) {
          persistLocalDecks(next);
        }
        return next;
      });

      if (isAccountMode && serverSync) {
        serverSync.deleteUserDeck(id).then(res => {
          if (res.success && res.decks) {
            setSavedDecks(res.decks);
          }
        });
      }
    },
    [isAccountMode, serverSync?.deleteUserDeck],
  );

  return { savedDecks, saveDeck, deleteDeck };
}
