'use client';

import { useEffect } from 'react';
import { predictionRequest } from '@/lib/predictionTransport';

declare global {
  interface Window {
    askPredictLAI?: (messages: string[]) => Promise<string>;
    predictionMemory?: (data: Record<string, unknown>) => Promise<unknown>;
  }
}

export function PredictionTransport({ account }: { account: string }) {
  useEffect(() => {
    window.askPredictLAI = async (messages) => {
      if (!Array.isArray(messages) || messages.length === 0 || messages.length > 8) {
        throw Error('Invalid messages');
      }
      const { category, result } = await predictionRequest({ category: 'chat', messages }, account || undefined);
      if (category !== 'chat' || typeof result !== 'string') throw Error();
      return result;
    };
    if (account) {
      window.predictionMemory = async (data) => {
        const { category, result } = await predictionRequest({ ...data, category: 'memory' }, account);
        if (category !== 'memory') throw Error();
        return result;
      };
    }
    return () => {
      delete window.askPredictLAI;
      delete window.predictionMemory;
    };
  }, [account]);
  return null;
}
