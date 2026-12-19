import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { cookies } from 'next/headers';
import { cache } from 'react';

export function firebaseAdmin() {
  const key = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const app = getApps().find(app => app.name === "lexino-auth") ?? initializeApp({
    projectId: 'lexinoai',
    ...(key ? { credential: cert(JSON.parse(key)) } : {}),
  }, "lexino-auth");
  return getAuth(app);
}

export const sessionName = 'lexino_session';
export async function verifySession(value?: string) {
  if (!value) return { userId: null };
  try {
    const token = await firebaseAdmin().verifySessionCookie(value, true);
    if (token.email_verified && token.email) return { userId: token.uid };
  } catch { /* expired, invalid or revoked */ }
  return { userId: null };
}

export const auth = cache(async () => verifySession((await cookies()).get(sessionName)?.value));

function profile(u: UserRecord) {
  const [firstName, ...rest] = (u.displayName || '').split(' ');
  return {
    id: u.uid, emailVerified: u.emailVerified, firstName, lastName: rest.join(' '), username: u.displayName || '',
    emailAddresses: [{ emailAddress: u.email || '' }], imageUrl: u.photoURL || '',
    publicMetadata: u.customClaims || {}, createdAt: Date.parse(u.metadata.creationTime),
    lastSignInAt: Date.parse(u.metadata.lastSignInTime), banned: u.disabled,
  };
}

export const currentUser = cache(async () => {
  const { userId } = await auth();
  return userId ? profile(await firebaseAdmin().getUser(userId)) : null;
});

export async function identityClient() {
  const service = firebaseAdmin();
  async function allUsers() {
    const users = [];
    let cursor: string | undefined;
    do {
      const page = await service.listUsers(1000, cursor);
      users.push(...page.users);
      cursor = page.pageToken;
    } while (cursor);
    return users;
  }
  let pending: ReturnType<typeof allUsers> | undefined;
  const list = () => pending ??= allUsers();
  return { users: {
    getUser: async (id: string) => profile(await service.getUser(id)),
    deleteUser: (id: string) => service.deleteUser(id),
    getCount: async () => (await list()).length,
    async getUserList({ query, limit, offset }: {query?: string; limit:number; offset:number; orderBy?:string}) {
      const matches = (await list()).filter(u => !query ||
        [u.email,u.uid,u.displayName].some(v => v?.toLowerCase().includes(query.toLowerCase())));
      return { data: matches.map(profile).sort((a,b) => b.createdAt-a.createdAt).slice(offset,offset+limit) };
    },
    async updateUserMetadata(id: string, data: { publicMetadata: Record<string, unknown> }) {
      const user = await service.getUser(id);
      await service.setCustomUserClaims(id, { ...user.customClaims, ...data.publicMetadata });
    }
  }};
}
