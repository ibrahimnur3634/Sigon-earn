import { initializeApp } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-app.js";

import {
    getAuth,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signOut,
    reload,
    linkWithPhoneNumber,
    RecaptchaVerifier,
    browserLocalPersistence,
    setPersistence,
    onAuthStateChanged,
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

export function normalizeKenyanPhoneNumber(phone) {
    const digits = phone.replace(/[\s()-]/g, "");
    let normalized = digits;

    if (/^0[17]\d{8}$/.test(digits)) {
        normalized = `+254${digits.slice(1)}`;
    } else if (/^254[17]\d{8}$/.test(digits)) {
        normalized = `+${digits}`;
    }

    if (!/^\+254[17]\d{8}$/.test(normalized)) {
        throw new Error("Enter a valid Kenyan mobile number, such as +254712345678.");
    }

    return normalized;
}

function makeUserProfile(user, fullName, email, phoneNumber) {
    return {
        uid: user.uid,
        fullName: fullName.trim(),
        email: user.email || email,
        phoneNumber,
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

function appError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

async function getVerifiedAuthPhoneNumber(user, expectedPhoneNumber) {
    await reload(user);
    await user.getIdToken(true);
    const token = await user.getIdTokenResult();
    const phoneNumber = user.phoneNumber;

    if (!phoneNumber || token.claims.phone_number !== phoneNumber) {
        throw appError(
            "app/phone-not-linked",
            "Link and verify a phone number with Firebase Authentication before saving your profile."
        );
    }

    const normalizedPhoneNumber = normalizeKenyanPhoneNumber(phoneNumber);
    if (expectedPhoneNumber && normalizedPhoneNumber !== expectedPhoneNumber) {
        throw appError(
            "app/verified-phone-mismatch",
            "Use the phone number already verified with Firebase Authentication."
        );
    }

    return normalizedPhoneNumber;
}

export async function requestProfilePhoneVerification(phone, recaptchaContainerId) {
    const user = auth.currentUser;
    if (!user) {
        throw appError("app/not-authenticated", "Sign in before verifying a phone number.");
    }

    const phoneNumber = normalizeKenyanPhoneNumber(phone);
    if (user.phoneNumber) {
        await getVerifiedAuthPhoneNumber(user, phoneNumber);
        return { alreadyVerified: true, phoneNumber };
    }

    const verifier = new RecaptchaVerifier(auth, recaptchaContainerId, {});
    try {
        const confirmationResult = await linkWithPhoneNumber(user, phoneNumber, verifier);
        verifier.clear();
        return { alreadyVerified: false, confirmationResult, phoneNumber, uid: user.uid };
    } catch (error) {
        verifier.clear();
        throw error;
    }
}

export async function confirmProfilePhoneVerification(challenge, verificationCode) {
    const user = auth.currentUser;
    if (!user || !challenge || challenge.uid !== user.uid || challenge.alreadyVerified) {
        throw appError("app/invalid-phone-verification", "Start phone verification again.");
    }
    if (!/^\d{6}$/.test(verificationCode.trim())) {
        throw appError("app/invalid-verification-code", "Enter the six-digit verification code.");
    }

    const result = await challenge.confirmationResult.confirm(verificationCode.trim());
    await getVerifiedAuthPhoneNumber(
        result.user,
        challenge.phoneNumber
    );
    return result.user;
}

async function ensureUserProfile(user, fullName, email) {
    const phoneNumber = await getVerifiedAuthPhoneNumber(user);
    const profileRef = doc(db, "users", user.uid);
    try {
        await runTransaction(db, async (transaction) => {
            const existingProfile = await transaction.get(profileRef);
            if (!existingProfile.exists()) {
                transaction.set(
                    profileRef,
                    makeUserProfile(user, fullName, email, phoneNumber)
                );
                return;
            }

            const profile = existingProfile.data();
            const hasValidPhoneNumber = typeof profile.phoneNumber === "string"
                && /^\+254[17]\d{8}$/.test(profile.phoneNumber);
            if (hasValidPhoneNumber && profile.phoneNumber !== phoneNumber) {
                throw appError(
                    "app/profile-phone-mismatch",
                    "The saved profile phone does not match the verified Firebase phone. Contact support before changing it."
                );
            }
            const missingFields = {};
            if (!hasValidPhoneNumber) {
                missingFields.phoneNumber = phoneNumber;
            }
            if (!Object.prototype.hasOwnProperty.call(profile, "role")) {
                missingFields.role = "user";
            }
            if (Object.keys(missingFields).length > 0) {
                transaction.update(profileRef, missingFields);
            }
        });
    } catch (error) {
        if (error.code?.startsWith("app/")) {
            throw error;
        }
        throw profileSaveError(error);
    }
}

export async function recoverUserProfile(fullName, email) {
    const user = auth.currentUser;
    const normalizedEmail = email.trim().toLowerCase();
    if (!user || user.email?.toLowerCase() !== normalizedEmail) {
        throw new Error("Sign in with the account email before recovering its profile.");
    }

    await ensureUserProfile(user, fullName, normalizedEmail);
    return user;
}

export async function registerUser(fullName, email, phone, password) {
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedPhone = normalizeKenyanPhoneNumber(phone);

    await setPersistence(auth, browserLocalPersistence);

    let user;
    let isNewAccount = false;
    try {
        ({ user } = await createUserWithEmailAndPassword(
            auth,
            normalizedEmail,
            password
        ));
        isNewAccount = true;
    } catch (error) {
        if (error.code !== "auth/email-already-in-use") {
            throw error;
        }

        // Existing accounts may only use registration to recover a missing profile.
        try {
            ({ user } = await signInWithEmailAndPassword(
                auth,
                normalizedEmail,
                password
            ));
        } catch (signInError) {
            if (signInError.code === "auth/invalid-credential"
                || signInError.code === "auth/wrong-password"
                || signInError.code === "auth/user-not-found") {
                const duplicateError = new Error(
                    "An account already exists for this email. Sign in with its password or reset that password.",
                    { cause: signInError }
                );
                duplicateError.code = "auth/email-already-in-use";
                throw duplicateError;
            }
            throw signInError;
        }

        let existingProfile;
        try {
            existingProfile = await getUserProfile(user.uid);
        } catch (profileError) {
            throw profileReadError(profileError);
        }
        if (existingProfile.exists()) {
            await signOut(auth);
            const duplicateError = new Error(
                "An account already exists for this email. Please log in instead."
            );
            duplicateError.code = "auth/email-already-in-use";
            throw duplicateError;
        }
    }

    if (!isNewAccount) {
        await getVerifiedAuthPhoneNumber(user, normalizedPhone);
        await ensureUserProfile(user, fullName, normalizedEmail);
        return { user, profileReady: true };
    }

    return { user, profileReady: false };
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

    try {
        await reload(user);
        await user.getIdToken(true);
    } catch (error) {
        console.error("Refreshing the authenticated user session failed.", {
            firebaseCode: error.code || "unknown",
            stage: "session-refresh"
        });
        await signOut(auth);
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

    if (!profile.exists()) {
        console.warn("Authenticated account has no Firestore user profile.", {
            firebaseCode: "app/missing-user-profile",
            stage: "profile-read",
            outcome: "not-found"
        });
        const fullName = user.displayName?.trim() || "";
        const phoneNumber = typeof user.phoneNumber === "string"
            && /^\+254[17]\d{8}$/.test(user.phoneNumber)
            ? user.phoneNumber
            : "";

        if (fullName.length >= 2 && fullName.length <= 100 && phoneNumber) {
            await ensureUserProfile(
                user,
                fullName,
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
