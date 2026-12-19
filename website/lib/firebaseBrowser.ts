import { getApps, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, inMemoryPersistence, setPersistence,
  signInWithEmailAndPassword, signInWithPopup, signOut } from 'firebase/auth';

export async function login(email?: string, password?: string) {
  const app = getApps()[0] ?? initializeApp({
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    projectId: 'lexinoai', authDomain: 'lexinoai.firebaseapp.com',
    appId: '1:249040966651:web:7c63d0e421b8e191d4b15e',
  });
  const auth = getAuth(app);
  await setPersistence(auth, inMemoryPersistence);
  try {
    const result = email && password
      ? await signInWithEmailAndPassword(auth,email,password)
      : await signInWithPopup(auth,new GoogleAuthProvider());
    if (!result.user.emailVerified) throw new Error('Verify your email using Forgot password before signing in.');
    const res = await fetch('/api/auth/session', {
      method:'POST', headers:{'Content-Type':'application/json','x-lexino-auth':'1'},
      body:JSON.stringify({token:await result.user.getIdToken()})
    });
    if (!res.ok) throw new Error('Session could not be started. Please sign in again.');
  } finally { await signOut(auth); }
}

export async function emailCode(purpose:'signup'|'reset', email:string, code?:string, password?:string, name?:string) {
  const res = await fetch('/api/auth/code', {
    method:'POST', headers:{'Content-Type':'application/json','x-lexino-auth':'1'},
    body:JSON.stringify({purpose,email,code,password,name})
  });
  if (!res.ok) throw new Error('Check your email and code or try again later.');
  if (code && password) await login(email,password);
}
