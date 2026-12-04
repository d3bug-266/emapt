// Firebase backend: Google sign-in + one Firestore document per user holding the synced progress.
// Bundled by esbuild into public/backend.js and exposed as window.EmaptBackend.
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithPopup, signInWithRedirect, GoogleAuthProvider, signOut, browserLocalPersistence, setPersistence } from 'firebase/auth';
import { getFirestore, doc, onSnapshot, getDoc, runTransaction } from 'firebase/firestore';

let app = null; let auth = null; let db = null;

const isPlaceholder = (cfg) => !cfg || !cfg.apiKey || !cfg.projectId || /^YOUR_/.test(cfg.apiKey) || /^YOUR_/.test(cfg.projectId);

const MESSAGES = {
  'auth/popup-closed-by-user': 'Sign-in was cancelled.',
  'auth/cancelled-popup-request': 'Sign-in was cancelled.',
  'auth/operation-not-allowed': 'Google sign-in is not enabled yet in the Firebase console (Authentication > Sign-in method).',
  'auth/unauthorized-domain': 'This website address is not authorised. Add it in Firebase console > Authentication > Settings > Authorized domains.',
  'auth/network-request-failed': 'No connection. Check your internet and try again.',
  'permission-denied': 'Access denied. Check that the Firestore rules from the README are published.',
};
const friendly = (e) => new Error(MESSAGES[(e && e.code) || ''] || (e && e.message) || 'Something went wrong.');
const wrap = async (fn) => { try { return await fn(); } catch (e) { throw friendly(e); } };
const ref = (uid) => doc(db, 'users', uid, 'data', 'progress');

window.EmaptBackend = {
  configured: false,
  init(cfg) {
    if (isPlaceholder(cfg)) return false;
    app = initializeApp(cfg);
    auth = getAuth(app);
    setPersistence(auth, browserLocalPersistence).catch(() => {});
    db = getFirestore(app);
    this.configured = true;
    return true;
  },
  onAuth(cb) {
    return onAuthStateChanged(auth, (u) => cb(u ? { uid: u.uid, email: u.email || '', name: u.displayName || '', photo: u.photoURL || '' } : null));
  },
  google: () => wrap(async () => {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try { await signInWithPopup(auth, provider); }
    catch (e) { if (e && e.code === 'auth/popup-blocked') await signInWithRedirect(auth, provider); else throw e; }
  }),
  signOut: () => signOut(auth),
  fetch: (uid) => wrap(async () => { const s = await getDoc(ref(uid)); return s.exists() ? s.data() : null; }),
  subscribe(uid, cb, onError) {
    return onSnapshot(ref(uid), (s) => cb({ data: s.exists() ? s.data() : null, fromCache: s.metadata.fromCache }), (e) => onError && onError(friendly(e)));
  },
  /**
   * Writes only if nobody else has written a newer revision than `baseRev` since we last synced.
   * Resolves { ok: true } or { conflict: <current remote doc> } so the caller can merge and retry.
   */
  push: (uid, payload, baseRev) => wrap(() => runTransaction(db, async (tx) => {
    const r = ref(uid);
    const cur = await tx.get(r);
    if (cur.exists()) {
      const d = cur.data();
      if ((d.rev || 0) > baseRev && d.updatedBy !== payload.updatedBy) return { conflict: d };
      payload = { ...payload, rev: Math.max(payload.rev, (d.rev || 0) + 1) };
    }
    tx.set(r, payload);
    return { ok: true, rev: payload.rev };
  })),
};
