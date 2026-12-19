'use client';

import { UserButton, signOut, useUser } from '@/components/auth/AccountControls';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export function ChatUserButtonMount() {
  const [target, setTarget] = useState<HTMLElement | null>(null);

  const { isLoaded } = useUser();

  useEffect(() => {
    let currentTarget: HTMLElement | null = null;

    const checkSlot = () => {
      const activeEl = document.getElementById('clerkHeaderSlot');
      if (activeEl) {
        if (activeEl !== currentTarget) {
          currentTarget = activeEl;
          setTarget(activeEl);
        }
      } else {
        if (currentTarget !== null) {
          currentTarget = null;
          setTarget(null);
        }
      }
    };

    // Run check immediately and set a periodic verification loop
    checkSlot();
    const interval = setInterval(checkSlot, 150);

    return () => {
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    // Expose signOut helper globally so script.js can invoke it directly
    (window as any).lexinoSignOut = async () => {
      await signOut();
      const isProd = window.location.hostname.endsWith('lexinoai.in');
      window.location.href = isProd ? 'https://www.lexinoai.in' : '/';
    };
    
    return () => {
      delete (window as any).lexinoSignOut;
    };
  }, [signOut]);

  if (!target) return null;

  const isProd = typeof window !== 'undefined' && window.location.hostname.endsWith('lexinoai.in');
  const logoutUrl = isProd ? 'https://www.lexinoai.in' : '/';

  return createPortal(
    <div className="clerk-header-user">
      {!isLoaded ? (
        <div className="clerk-loading-skeleton" />
      ) : (
        <UserButton
          afterSignOutUrl={logoutUrl}

        />
      )}
    </div>,
    target
  );
}
