import { initializeApp } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-app.js";

import {
    getAuth,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signOut,
    browserLocalPersistence,
    setPersistence,
    onAuthStateChanged,
    updateProfile,
    sendPasswordResetEmail,
    verifyPasswordResetCode,
    confirmPasswordReset
} from "https://www.gstatic.com/firebasejs/12.5.0/firebase-auth.js";

import {
    getFirestore,
    doc,
    getDoc,
    runTransaction,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.5.0/firebase-firestore.js";

import { getFunctions } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-functions.js";

// FIREBASE CONFIGURATION
const firebaseConfig = {
    apiKey: "AIzaSyCoAGWe4zoN4dCyQWtouye_XVJ04yZBLhw",
    authDomain: "sigon-earn.firebaseapp.com",
    projectId: "sigon-earn",
    storageBucket: "sigon-earn.firebasestorage.app",
    messagingSenderId: "169686522677",
    appId: "1:169686522677:web:787e0084b11e640d840a7c",
    measurementId: "G-D5DF7QNB17"
};

// INITIALIZE FIREBASE
const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, "us-central1");
export {
    sendPasswordResetEmail,
    verifyPasswordResetCode,
    confirmPasswordReset
};

export function normalizeUsername(username) {
    if (typeof username !== "string") {
        throw new Error("Enter a username between 2 and 32 characters.");
    }

    const normalizedUsername = username.trim().replace(/\s+/g, " ");
    if (normalizedUsername.length < 2 || normalizedUsername.length > 32) {
        throw new Error("Enter a username between 2 and 32 characters.");
    }

    return normalizedUsername;
}

export function getUserProfile(uid) {
    const profileRef = doc(db, "users", uid);
    return getDoc(profileRef).catch((error) => {
        const authUid = auth.currentUser?.uid || null;
        console.error("Firestore profile read failed.", {
            projectId: firebaseConfig.projectId,
            firebaseCode: error.code || "unknown",
            authenticated: authUid !== null,
            requestedUidMatchesAuthUid: authUid === uid,
            profilePathMatchesRequestedUid: profileRef.path === `users/${uid}`,
            profilePathMatchesAuthUid: authUid !== null
                && profileRef.path === `users/${authUid}`
        });
        throw error;
    });
}

function makeUserProfile(user, username, email) {
    return {
        uid: user.uid,
        username,
        email: user.email || email,
        createdAt: serverTimestamp(),
        accountStatus: "registered",
        role: "user"
    };
}

function profileSaveError(error) {
    const wrappedError = new Error(
        "Firebase Authentication succeeded, but the Firestore user profile could not be saved.",
        { cause: error }
    );
    wrappedError.code = firestoreErrorCode(error);
    wrappedError.registrationStage = "profile";
    wrappedError.profileOperation = "transaction";
    return wrappedError;
}

function profileReadError(error) {
    const wrappedError = new Error(
        "Firebase Authentication succeeded, but the Firestore user profile could not be checked.",
        { cause: error }
    );
    wrappedError.code = firestoreErrorCode(error);
    wrappedError.registrationStage = "profile";
    wrappedError.profileOperation = "read";
    return wrappedError;
}

function missingUserProfileError() {
    const error = new Error(
        "Your Firebase account is authenticated, but its Firestore profile is missing."
    );
    error.code = "app/missing-user-profile";
    return error;
}

function firestoreErrorCode(error) {
    const code = error.code || "unknown";
    return code.startsWith("firestore/") ? code : `firestore/${code}`;
}

async function ensureUserProfile(user, username, email) {
    let savedUsername = username;
    const profileRef = doc(db, "users", user.uid);
    try {
        await runTransaction(db, async (transaction) => {
            const existingProfile = await transaction.get(profileRef);
            if (!existingProfile.exists()) {
                transaction.set(
                    profileRef,
                    makeUserProfile(user, username, email)
                );
                return;
            }

            const profile = existingProfile.data();
            if (typeof profile.username === "string"
                && profile.username.trim().length >= 2
                && profile.username.trim().length <= 32) {
                savedUsername = profile.username.trim();
            } else {
                const legacyUsername = typeof profile.fullName === "string"
                    ? profile.fullName.trim()
                    : "";
                savedUsername = legacyUsername.length >= 2 && legacyUsername.length <= 32
                    ? legacyUsername
                    : username;
                transaction.update(profileRef, { username: savedUsername });
            }
        });
    } catch (error) {
        if (error.code?.startsWith("app/")) {
            throw error;
        }
        throw profileSaveError(error);
    }

    if (user.displayName !== savedUsername) {
        await updateProfile(user, { displayName: savedUsername });
    }
    return savedUsername;
}

export async function recoverUserProfile(username, email) {
    const user = auth.currentUser;
    const normalizedEmail = email.trim().toLowerCase();
    if (!user || user.email?.toLowerCase() !== normalizedEmail) {
        throw new Error("Sign in with the account email before recovering its profile.");
    }

    const normalizedUsername = normalizeUsername(username);
    await ensureUserProfile(user, normalizedUsername, normalizedEmail);
    return user;
}

export async function registerUser(username, email, password) {
    const normalizedUsername = normalizeUsername(username);
    const normalizedEmail = email.trim().toLowerCase();
    await setPersistence(auth, browserLocalPersistence);

    const { user } = await createUserWithEmailAndPassword(
        auth,
        normalizedEmail,
        password
    );
    await updateProfile(user, { displayName: normalizedUsername });
    await ensureUserProfile(user, normalizedUsername, normalizedEmail);
    return user;
}

export async function loginUser(email, password) {
    let user;
    try {
        await setPersistence(auth, browserLocalPersistence);
        ({ user } = await signInWithEmailAndPassword(
            auth,
            email.trim().toLowerCase(),
            password
        ));
    } catch (error) {
        console.error("Firebase Authentication sign-in failed.", {
            firebaseCode: error.code || "unknown",
            stage: "authentication"
        });
        throw error;
    }

    let profile;
    try {
        profile = await getUserProfile(user.uid);
    } catch (error) {
        console.error("Loading the authenticated user's Firestore profile failed.", {
            firebaseCode: error.code || "unknown",
            stage: "profile-read"
        });
        throw profileReadError(error);
    }

    if (profile.exists()) {
        const profileUsername = profile.data().username;
        if (typeof profileUsername === "string" && profileUsername.trim()) {
            if (user.displayName !== profileUsername.trim()) {
                await updateProfile(user, { displayName: profileUsername.trim() });
            }
        } else if (typeof profile.data().fullName === "string"
            && profile.data().fullName.trim().length >= 2
            && profile.data().fullName.trim().length <= 32) {
            await ensureUserProfile(
                user,
                normalizeUsername(profile.data().fullName),
                user.email || email.trim().toLowerCase()
            );
        }
    } else {
        console.warn("Authenticated account has no Firestore user profile.", {
            firebaseCode: "app/missing-user-profile",
            stage: "profile-read",
            outcome: "not-found"
        });
        const username = user.displayName?.trim() || "";

        if (username.length >= 2 && username.length <= 32) {
            await ensureUserProfile(
                user,
                normalizeUsername(username),
                user.email || email.trim().toLowerCase()
            );
        } else {
            throw missingUserProfileError();
        }
    }

    return user;
}

export async function logoutUser() {
    await signOut(auth);
}

export { onAuthStateChanged };
