// Bundle entry: the ONLY Firebase SDK surface seigan48 uses. Built into vendor/firebase.js by tools/build-vendor.mjs
// so the site keeps serving first-party scripts (CSP script-src 'self' + the single Google auth helper, see _headers).
export { initializeApp } from 'firebase/app';
export {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, reauthenticateWithPopup, onAuthStateChanged, onIdTokenChanged, signOut, getIdTokenResult,
} from 'firebase/auth';
export {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, query, where, onSnapshot,
  writeBatch, serverTimestamp, Timestamp, getDocs, getDoc, getDocFromServer, getCountFromServer, setDoc, updateDoc,
  terminate, clearIndexedDbPersistence,
} from 'firebase/firestore';
