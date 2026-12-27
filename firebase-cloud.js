import { firebaseConfig } from "./firebase-config.js";

const FIREBASE_SDK_VERSION = "13.5.1";
const CHAT_LIMIT = 50;
const MESSAGES_PER_CHAT_LIMIT = 80;

let auth = null;
let firestore = null;
let appCheck = null;
let firebaseModules = null;

const LOCAL_ASSISTANT_API = "http://localhost:8080";

function isConfigured() {
  return Boolean(
    firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId,
  );
}

function isLocalDevelopmentOrigin() {
  return typeof location !== "undefined" &&
    location.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port === "8000";
}

async function loadFirebaseModules() {
  if (!firebaseModules) {
    const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
    const [appModule, authModule, firestoreModule, appCheckModule] = await Promise.all([
      import(`${base}/firebase-app.js`),
      import(`${base}/firebase-auth.js`),
      import(`${base}/firebase-firestore.js`),
      import(`${base}/firebase-app-check.js`),
    ]);
    firebaseModules = { appModule, authModule, firestoreModule, appCheckModule };
  }
  return firebaseModules;
}

export async function initializeCloud() {
  if (!isConfigured()) {
    return {
      configured: false,
      aiAvailable: isLocalDevelopmentOrigin(),
      userKind: "offline",
      message: isLocalDevelopmentOrigin()
        ? "Local Gemini agent · requests use the backend on this computer; history stays in this browser session."
        : "Firebase setup is needed for the hosted Gemini agent and cloud history. Live charts remain available.",
    };
  }

  try {
    const { appModule, authModule, firestoreModule, appCheckModule } = await loadFirebaseModules();
    const app = appModule.initializeApp(firebaseConfig);
    auth = authModule.getAuth(app);
    firestore = firestoreModule.getFirestore(app);
    if (firebaseConfig.appCheckSiteKey) {
      appCheck = appCheckModule.initializeAppCheck(app, {
        provider: new appCheckModule.ReCaptchaV3Provider(firebaseConfig.appCheckSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
    }

    const currentUser = await new Promise((resolve, reject) => {
      let unsubscribe = () => {};
      unsubscribe = authModule.onAuthStateChanged(
        auth,
        (user) => {
          unsubscribe();
          resolve(user);
        },
        (error) => {
          unsubscribe();
          reject(error);
        },
      );
    });
    if (!currentUser) {
      await authModule.signInAnonymously(auth);
    }

    return {
      configured: true,
      appCheckConfigured: Boolean(appCheck),
      userKind: auth.currentUser?.isAnonymous ? "guest" : "signed-in",
      message: auth.currentUser?.isAnonymous
        ? "Firebase guest account · private cloud chat history for this browser."
        : "Firebase account connected · cloud chat history enabled.",
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Firebase initialization failed.";
    throw new Error(`Firebase could not be initialized: ${reason}`);
  }
}

export async function requestAssistantReply(message, history, marketContext) {
  const localDevelopment = !isConfigured() && isLocalDevelopmentOrigin();
  const headers = { "Content-Type": "application/json" };
  let baseUrl;

  if (localDevelopment) {
    baseUrl = LOCAL_ASSISTANT_API;
  } else {
    if (!auth?.currentUser) {
      throw new Error("Firebase sign-in is not ready. Check the Firebase setup and try again.");
    }
    if (!appCheck) {
      throw new Error("Firebase App Check is not configured. Add its reCAPTCHA site key before using cloud AI.");
    }

    const token = await auth.currentUser.getIdToken();
    const appCheckToken = await firebaseModules.appCheckModule.getToken(appCheck, false);
    headers.Authorization = `Bearer ${token}`;
    headers["X-Firebase-AppCheck"] = appCheckToken.token;
    baseUrl = firebaseConfig.apiBaseUrl.trim().replace(/\/+$/, "");
  }

  let response;
  try {
    response = await fetch(`${baseUrl}/api/assistant`, {
      method: "POST",
      headers,
      body: JSON.stringify({ message, history, market_context: marketContext }),
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(localDevelopment
        ? "The local AI backend could not be reached. Start it on http://localhost:8080 and try again."
        : "The Flowstate API could not be reached. Check the Firebase Hosting and Cloud Run setup.");
    }
    throw error;
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`The Flowstate API returned an unreadable response (HTTP ${response.status}).`);
    }
    throw error;
  }
  if (!response.ok) {
    const detail = typeof payload.detail === "string" ? payload.detail : `Request failed (HTTP ${response.status}).`;
    throw new Error(detail);
  }
  if (typeof payload.answer !== "string" || !payload.answer.trim() ||
      payload.provider !== "Gemini") {
    throw new Error("The Flowstate API returned an invalid assistant response.");
  }
  return { answer: payload.answer, provider: payload.provider };
}

export function watchAssistantChats(onChats, onError) {
  if (!firestore || !auth?.currentUser) {
    throw new Error("Firebase cloud history is not initialized.");
  }

  const { collection, limit, onSnapshot, orderBy, query } = firebaseModules.firestoreModule;
  const chats = collection(firestore, "users", auth.currentUser.uid, "chats");
  const recentChats = query(chats, orderBy("updatedAt", "desc"), limit(CHAT_LIMIT));
  return onSnapshot(
    recentChats,
    (snapshot) => onChats(snapshot.docs.map((document) => ({ id: document.id, ...document.data() }))),
    onError,
  );
}

export async function saveAssistantChat(thread) {
  if (!firestore || !auth?.currentUser) {
    throw new Error("Firebase cloud history is not initialized.");
  }
  const { doc, setDoc } = firebaseModules.firestoreModule;
  const reference = doc(firestore, "users", auth.currentUser.uid, "chats", thread.id);
  await setDoc(reference, {
    title: thread.title.slice(0, 240),
    updatedAt: thread.updatedAt,
    messages: thread.messages.slice(-MESSAGES_PER_CHAT_LIMIT).map((message) => ({
      role: message.role,
      kind: message.kind,
      text: message.text.slice(0, 2_400),
      createdAt: message.createdAt,
      ...(message.provider ? { provider: message.provider } : {}),
    })),
  });
}

export async function deleteAssistantChat(threadId) {
  if (!firestore || !auth?.currentUser) {
    throw new Error("Firebase cloud history is not initialized.");
  }
  if (typeof threadId !== "string" || !threadId.trim() || threadId.includes("/")) {
    throw new Error("The Gemini chat identifier is invalid.");
  }
  const { deleteDoc, doc } = firebaseModules.firestoreModule;
  await deleteDoc(doc(firestore, "users", auth.currentUser.uid, "chats", threadId));
}
