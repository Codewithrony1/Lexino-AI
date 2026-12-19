import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
export function firebaseAdmin() {
  const key = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const app = getApps().find(app => app.name === "lexino-auth") ?? initializeApp({
    projectId: 'lexinoai',
    ...(key ? { credential: cert(JSON.parse(key)) } : {}),
  }, "lexino-auth");
  return getAuth(app);
}

function profile(u: UserRecord) {
  const [firstName, ...rest] = (u.displayName || '').split(' ');
  return {
    id: u.uid, emailVerified: u.emailVerified, firstName, lastName: rest.join(' '), username: u.displayName || '',
    emailAddresses: [{ emailAddress: u.email || '' }], imageUrl: u.photoURL || '',
    publicMetadata: u.customClaims || {}, createdAt: Date.parse(u.metadata.creationTime),
    lastSignInAt: Date.parse(u.metadata.lastSignInTime), banned: u.disabled,
  };
}

export function getFirebaseServerClient() {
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
