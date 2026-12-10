import React, { createContext, useContext, useEffect } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { useQueryClient } from '@tanstack/react-query';
import { db, handleFirestoreError, isFirestoreOfflineError, OperationType } from '../lib/firebase';
import { useAuth } from './AuthContext';

interface RealtimeContextValue {
  reconnect: () => void;
}

const RealtimeContext = createContext<RealtimeContextValue>({
  reconnect: () => undefined,
});

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const { authReady, profile } = useAuth();
  const uid = profile?.id ?? null;

  // Bounded live feed listener for public questions (replaces WebSocket polling)
  useEffect(() => {
    if (!authReady) return;
    const path = 'questions';
    const liveQuestionsQuery = query(
      collection(db, path),
      where('status', 'in', ['open', 'answered', 'archived']),
      limit(30)
    );

    const unsubscribe = onSnapshot(
      liveQuestionsQuery,
      () => {
        queryClient.invalidateQueries({ queryKey: ['home'] });
        queryClient.invalidateQueries({ queryKey: ['questions'] });
        queryClient.invalidateQueries({ queryKey: ['my-questions'] });
      },
      (error) => {
        if (isFirestoreOfflineError(error)) return;
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [authReady, queryClient]);

  // Auth-gated live listener for user notifications & One Voice updates
  useEffect(() => {
    if (!authReady || !uid) return;
    const notifPath = `users/${uid}/notifications`;
    const notifQuery = query(collection(db, notifPath), limit(25));

    const unsubNotifs = onSnapshot(
      notifQuery,
      () => {
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
      },
      (error) => {
        if (isFirestoreOfflineError(error)) return;
        handleFirestoreError(error, OperationType.LIST, notifPath);
      }
    );

    const ovPath = 'oneVoiceDeliveries';
    const ovQuery = query(
      collection(db, ovPath),
      where('askerId', '==', uid),
      limit(25)
    );

    const unsubOv = onSnapshot(
      ovQuery,
      () => {
        queryClient.invalidateQueries({ queryKey: ['one-voice'] });
      },
      (error) => {
        if (isFirestoreOfflineError(error)) return;
        handleFirestoreError(error, OperationType.LIST, ovPath);
      }
    );

    return () => {
      unsubNotifs();
      unsubOv();
    };
  }, [authReady, uid, queryClient]);

  useEffect(() => {
    const onOnline = () => {
      queryClient.invalidateQueries();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [queryClient]);

  return (
    <RealtimeContext.Provider
      value={{
        reconnect: () => {
          queryClient.invalidateQueries();
        },
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime() {
  return useContext(RealtimeContext);
}
