import { deleteUser, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  isFirestoreOfflineError,
  OperationType,
} from './firebase';
import {
  readOfflineFallback,
  readOfflineSession,
  recordCacheableResponse,
} from './offlineCache';
import {
  analyzeContentSafety,
  ANSWER_TYPES,
  BLUEPRINT_LIMITS,
  clampString,
  computeAnswerQualityScore,
  CRISIS_RESOURCES,
  generateFirestoreId,
  QUESTION_CATEGORIES,
  QUESTION_TYPES,
  REACTION_TYPES,
  REPORT_REASONS,
  sanitizeTags,
} from './safety';
import type {
  AnswerItem,
  CollectionItem,
  CrisisResources,
  DraftItem,
  NotificationItem,
  OneVoiceRequestItem,
  PerspectiveItem,
  QuestionCardItem,
  ThemeMode,
  UserProfile,
} from '../types';

export class ApiError extends Error {
  status: number;
  piiDetected?: boolean;
  constructor(message: string, status: number, piiDetected?: boolean) {
    super(message);
    this.status = status;
    this.piiDetected = piiDetected;
  }
}

const BOOTSTRAPPED_ADMIN_EMAIL = 'harikrishnareddy2801@gmail.com';
const VALID_REACTION_IDS = new Set<string>(REACTION_TYPES.map((r) => r.id));

function tsToIso(val: unknown): string {
  if (val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

function isOfflineNow(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === false
  );
}

function handleFirestoreOrOffline(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  offlineMessage = 'You appear to be offline right now. Please reconnect and try again.'
): never {
  if (error instanceof ApiError) {
    throw error;
  }
  if (isFirestoreOfflineError(error)) {
    throw new ApiError(offlineMessage, 503);
  }
  handleFirestoreError(error, operationType, path);
}

function requireSignedInUser(): User {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError('Please sign in with Google to continue.', 401);
  }
  return user;
}

function mapReactionCounts(raw: unknown): Record<string, number> {
  const counts: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return counts;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (VALID_REACTION_IDS.has(k) && typeof v === 'number' && v > 0) {
      counts[k] = v;
    }
  }
  return counts;
}

function computeEngagementScore(answerCount: number, reactionTotal: number): number {
  return answerCount * 3 + reactionTotal;
}

function mapQuestionDoc(
  data: DocumentData,
  uid: string | null,
  savedQuestionIds: Set<string>
): QuestionCardItem {
  const answerCount = typeof data.answerCount === 'number' ? data.answerCount : 0;
  const engagementScore = computeEngagementScore(answerCount, 0);
  const status =
    data.status === 'open' ||
    data.status === 'answered' ||
    data.status === 'archived' ||
    data.status === 'deleted' ||
    data.status === 'hidden'
      ? data.status
      : 'open';

  return {
    id: String(data.id),
    title: String(data.title || ''),
    body: String(data.body || ''),
    category: String(data.category || 'Life'),
    questionType: String(data.questionType || 'I Need Perspective'),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    status,
    isOneVoice: Boolean(data.isOneVoice),
    oneVoiceStatus: data.oneVoiceStatus ? String(data.oneVoiceStatus) : null,
    createdAt: tsToIso(data.createdAt),
    updatedAt: tsToIso(data.updatedAt),
    closedAt: data.closedAt ? tsToIso(data.closedAt) : null,
    answerCount,
    topAnswerPreview: data.topAnswerPreview ? String(data.topAnswerPreview) : null,
    topAnswerType: data.topAnswerType ? String(data.topAnswerType) : null,
    isOwner: Boolean(uid && data.authorId === uid),
    isSaved: savedQuestionIds.has(String(data.id)),
    authorLabel: uid && data.authorId === uid ? 'You (shown anonymously)' : 'Asked anonymously',
    isTrending: answerCount >= 2,
    engagementScore,
  };
}

function mapAnswerDoc(
  data: DocumentData,
  uid: string | null,
  savedAnswerIds: Set<string>,
  userReactionsMap: Map<string, Set<string>>
): AnswerItem {
  const id = String(data.id);
  const rxSet = userReactionsMap.get(id);
  return {
    id,
    questionId: String(data.questionId || ''),
    parentAnswerId: data.parentAnswerId ? String(data.parentAnswerId) : null,
    body: String(data.body || ''),
    answerType: String(data.answerType || 'My Advice'),
    createdAt: tsToIso(data.createdAt),
    updatedAt: tsToIso(data.updatedAt),
    isOwner: Boolean(uid && data.authorId === uid),
    isSaved: savedAnswerIds.has(id),
    reactionCounts: mapReactionCounts(data.reactionCounts),
    userReactions: rxSet ? Array.from(rxSet) : [],
    authorLabel: uid && data.authorId === uid ? 'You (shown anonymously)' : 'Anonymous Stranger',
    questionTitle: data.questionTitle ? String(data.questionTitle) : undefined,
    questionCategory: data.questionCategory ? String(data.questionCategory) : undefined,
  };
}

function mapPerspectiveDoc(
  data: DocumentData,
  savedAnswerIds: Set<string>,
  userReactionsMap: Map<string, Set<string>>
): PerspectiveItem {
  const id = String(data.id);
  const rxSet = userReactionsMap.get(id);
  return {
    id,
    questionId: String(data.questionId || ''),
    questionTitle: String(data.questionTitle || ''),
    questionCategory: String(data.questionCategory || 'Life'),
    body: String(data.body || ''),
    answerType: String(data.answerType || 'My Advice'),
    createdAt: tsToIso(data.createdAt),
    reactionCounts: mapReactionCounts(data.reactionCounts),
    userReactions: rxSet ? Array.from(rxSet) : [],
    isSaved: savedAnswerIds.has(id),
    authorLabel: 'Anonymous Stranger',
  };
}

async function fetchUserContextSets(uid: string | null): Promise<{
  savedQuestionIds: Set<string>;
  savedAnswerIds: Set<string>;
  userReactionsMap: Map<string, Set<string>>;
  hiddenQuestionIds: Set<string>;
}> {
  const savedQuestionIds = new Set<string>();
  const savedAnswerIds = new Set<string>();
  const userReactionsMap = new Map<string, Set<string>>();
  const hiddenQuestionIds = new Set<string>();

  if (!uid) {
    return { savedQuestionIds, savedAnswerIds, userReactionsMap, hiddenQuestionIds };
  }

  const [sqRes, saRes, rxRes, userRes] = await Promise.allSettled([
    getDocs(query(collection(db, 'users', uid, 'savedQuestions'), limit(100))),
    getDocs(query(collection(db, 'users', uid, 'savedAnswers'), limit(100))),
    getDocs(query(collection(db, 'users', uid, 'reactions'), limit(200))),
    getDoc(doc(db, 'users', uid)),
  ]);

  if (sqRes.status === 'fulfilled') {
    sqRes.value.forEach((d) => savedQuestionIds.add(d.id));
  } else if (!isFirestoreOfflineError(sqRes.reason)) {
    handleFirestoreError(sqRes.reason, OperationType.LIST, `users/${uid}/savedQuestions`);
  }

  if (saRes.status === 'fulfilled') {
    saRes.value.forEach((d) => savedAnswerIds.add(d.id));
  } else if (!isFirestoreOfflineError(saRes.reason)) {
    handleFirestoreError(saRes.reason, OperationType.LIST, `users/${uid}/savedAnswers`);
  }

  if (rxRes.status === 'fulfilled') {
    rxRes.value.forEach((d) => {
      const data = d.data();
      const aId = String(data.answerId || '');
      const rxType = String(data.reactionType || '');
      if (aId && rxType) {
        if (!userReactionsMap.has(aId)) userReactionsMap.set(aId, new Set());
        userReactionsMap.get(aId)!.add(rxType);
      }
    });
  } else if (!isFirestoreOfflineError(rxRes.reason)) {
    handleFirestoreError(rxRes.reason, OperationType.LIST, `users/${uid}/reactions`);
  }

  if (userRes.status === 'fulfilled') {
    if (userRes.value.exists()) {
      const hidden = userRes.value.data()?.privacySettings?.hiddenQuestionIds;
      if (Array.isArray(hidden)) {
        for (const h of hidden) hiddenQuestionIds.add(String(h));
      }
    }
  } else if (isFirestoreOfflineError(userRes.reason)) {
    const cachedSession = readOfflineSession();
    if (cachedSession?.id === uid && Array.isArray(cachedSession.privacySettings?.hiddenQuestionIds)) {
      for (const h of cachedSession.privacySettings.hiddenQuestionIds) {
        hiddenQuestionIds.add(String(h));
      }
    }
  } else {
    handleFirestoreError(userRes.reason, OperationType.GET, `users/${uid}`);
  }

  return { savedQuestionIds, savedAnswerIds, userReactionsMap, hiddenQuestionIds };
}

export async function resolveUserRole(user: User): Promise<'member' | 'moderator' | 'admin'> {
  if (
    user.email &&
    user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL &&
    user.emailVerified
  ) {
    return 'admin';
  }
  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    if (snap.exists()) {
      const role = snap.data()?.role;
      if (role === 'admin' || role === 'moderator') return role;
    }
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      return 'member';
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
  return 'member';
}

function buildFallbackProfile(
  firebaseUser: User,
  fallbackTheme: ThemeMode,
  role: 'member' | 'moderator' | 'admin'
): UserProfile {
  const cached = readOfflineSession();
  if (cached && cached.id === firebaseUser.uid) {
    return cached;
  }
  const rawAlias = clampString(
    firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'Quiet Listener',
    BLUEPRINT_LIMITS.MAX_ALIAS
  );
  const safeAlias =
    rawAlias.length >= BLUEPRINT_LIMITS.MIN_ALIAS ? rawAlias : 'Quiet Listener';

  return {
    id: firebaseUser.uid,
    email: firebaseUser.email,
    authProvider: 'google',
    privateAlias: safeAlias,
    role,
    notificationSettings: {
      answers: true,
      oneVoice: true,
      savedQuestions: true,
      drafts: true,
    },
    privacySettings: {
      keepActivityPrivate: true,
      allowAnonymousReplies: true,
      hiddenQuestionIds: [],
      blockedQuestionIds: [],
    },
    theme: fallbackTheme,
    accountStatus: 'active',
    createdAt: new Date().toISOString(),
  };
}

export async function ensureUserProfile(
  firebaseUser: User,
  fallbackTheme: ThemeMode = 'social-pulse'
): Promise<UserProfile> {
  const uid = firebaseUser.uid;
  const userPath = `users/${uid}`;
  const role = await resolveUserRole(firebaseUser);

  let snap;
  try {
    snap = await getDoc(doc(db, 'users', uid));
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      return buildFallbackProfile(firebaseUser, fallbackTheme, role);
    }
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!snap.exists()) {
    const rawAlias = clampString(
      firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'Quiet Listener',
      BLUEPRINT_LIMITS.MAX_ALIAS
    );
    const safeAlias =
      rawAlias.length >= BLUEPRINT_LIMITS.MIN_ALIAS ? rawAlias : 'Quiet Listener';

    const newDoc = {
      id: uid,
      email: clampString(firebaseUser.email || '', 254),
      authProvider: 'google' as const,
      privateAlias: safeAlias,
      notificationSettings: {
        answers: true,
        oneVoice: true,
        savedQuestions: true,
        drafts: true,
      },
      privacySettings: {
        keepActivityPrivate: true,
        allowAnonymousReplies: true,
        hiddenQuestionIds: [] as string[],
        blockedQuestionIds: [] as string[],
      },
      theme: fallbackTheme,
      accountStatus: 'active' as const,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'users', uid), newDoc);
      snap = await getDoc(doc(db, 'users', uid));
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        return buildFallbackProfile(firebaseUser, fallbackTheme, role);
      }
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  }

  const data = snap.data() || {};
  return {
    id: uid,
    email: data.email ? String(data.email) : firebaseUser.email,
    authProvider: 'google',
    privateAlias: String(data.privateAlias || 'Quiet Listener'),
    role,
    notificationSettings: {
      answers: Boolean(data.notificationSettings?.answers ?? true),
      oneVoice: Boolean(data.notificationSettings?.oneVoice ?? true),
      savedQuestions: Boolean(data.notificationSettings?.savedQuestions ?? true),
      drafts: Boolean(data.notificationSettings?.drafts ?? true),
    },
    privacySettings: {
      keepActivityPrivate: Boolean(data.privacySettings?.keepActivityPrivate ?? true),
      allowAnonymousReplies: Boolean(data.privacySettings?.allowAnonymousReplies ?? true),
      hiddenQuestionIds: Array.isArray(data.privacySettings?.hiddenQuestionIds)
        ? data.privacySettings.hiddenQuestionIds.map(String)
        : [],
      blockedQuestionIds: Array.isArray(data.privacySettings?.blockedQuestionIds)
        ? data.privacySettings.blockedQuestionIds.map(String)
        : [],
    },
    theme: (data.theme as ThemeMode) || fallbackTheme,
    accountStatus: (data.accountStatus as UserProfile['accountStatus']) || 'active',
    createdAt: tsToIso(data.createdAt),
  };
}

export const authApi = {
  deleteAccount: async (): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const subcollections = [
      'drafts',
      'savedQuestions',
      'savedAnswers',
      'collections',
      'reactions',
      'notifications',
    ] as const;

    try {
      const batch = writeBatch(db);
      for (const sub of subcollections) {
        const snap = await getDocs(query(collection(db, 'users', uid, sub), limit(100)));
        snap.forEach((d) => batch.delete(d.ref));
      }
      batch.delete(doc(db, 'users', uid));
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.DELETE, `users/${uid}`);
    }

    try {
      await deleteUser(user);
    } catch {
      await signOut(auth).catch(() => undefined);
    }
    return { ok: true };
  },
};

export const profileApi = {
  get: async (): Promise<{
    profile: UserProfile;
    stats: { questionsAsked: number; answersGiven: number; savedCount: number };
  }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{
        profile: UserProfile;
        stats: { questionsAsked: number; answersGiven: number; savedCount: number };
      }>('/profile');
      if (cached) return cached;
    }

    const user = requireSignedInUser();
    const uid = user.uid;
    const profile = await ensureUserProfile(user);

    try {
      const [qSnap, aSnap, sqSnap, saSnap] = await Promise.all([
        getDocs(query(collection(db, 'questions'), where('authorId', '==', uid), limit(100))),
        getDocs(query(collection(db, 'answers'), where('authorId', '==', uid), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'savedQuestions'), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'savedAnswers'), limit(100))),
      ]);

      const payload = {
        profile,
        stats: {
          questionsAsked: qSnap.size,
          answersGiven: aSnap.size,
          savedCount: sqSnap.size + saSnap.size,
        },
      };
      void recordCacheableResponse('/profile', payload);
      return payload;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{
          profile: UserProfile;
          stats: { questionsAsked: number; answersGiven: number; savedCount: number };
        }>('/profile');
        if (cached) return cached;
        return {
          profile,
          stats: { questionsAsked: 0, answersGiven: 0, savedCount: 0 },
        };
      }
      handleFirestoreError(error, OperationType.LIST, `users/${uid}`);
    }
  },

  update: async (payload: Partial<UserProfile>): Promise<{ profile: UserProfile }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const userPath = `users/${uid}`;
    const updates: Record<string, unknown> = { updatedAt: serverTimestamp() };

    if (typeof payload.privateAlias === 'string') {
      const alias = clampString(payload.privateAlias, BLUEPRINT_LIMITS.MAX_ALIAS);
      if (alias.length < BLUEPRINT_LIMITS.MIN_ALIAS) {
        throw new ApiError('Alias must be at least 2 characters.', 400);
      }
      updates.privateAlias = alias;
    }
    if (payload.notificationSettings) {
      updates.notificationSettings = {
        answers: Boolean(payload.notificationSettings.answers),
        oneVoice: Boolean(payload.notificationSettings.oneVoice),
        savedQuestions: Boolean(payload.notificationSettings.savedQuestions),
        drafts: Boolean(payload.notificationSettings.drafts),
      };
    }
    if (payload.privacySettings) {
      updates.privacySettings = {
        keepActivityPrivate: Boolean(payload.privacySettings.keepActivityPrivate),
        allowAnonymousReplies: Boolean(payload.privacySettings.allowAnonymousReplies),
        hiddenQuestionIds: (payload.privacySettings.hiddenQuestionIds || [])
          .map(String)
          .filter((id) => BLUEPRINT_LIMITS.ID_PATTERN.test(id))
          .slice(0, 200),
        blockedQuestionIds: (payload.privacySettings.blockedQuestionIds || [])
          .map(String)
          .filter((id) => BLUEPRINT_LIMITS.ID_PATTERN.test(id))
          .slice(0, 200),
      };
    }
    if (payload.theme) {
      updates.theme = payload.theme;
    }

    try {
      await updateDoc(doc(db, 'users', uid), updates);
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.UPDATE, userPath);
    }

    const profile = await ensureUserProfile(user);
    return { profile };
  },

  exportData: async (): Promise<Record<string, unknown>> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const profile = await ensureUserProfile(user);
    try {
      const [qSnap, aSnap, dSnap, sqSnap, saSnap, cSnap] = await Promise.all([
        getDocs(query(collection(db, 'questions'), where('authorId', '==', uid), limit(100))),
        getDocs(query(collection(db, 'answers'), where('authorId', '==', uid), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'drafts'), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'savedQuestions'), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'savedAnswers'), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'collections'), limit(100))),
      ]);
      return {
        exportedAt: new Date().toISOString(),
        profile,
        questions: qSnap.docs.map((d) => d.data()),
        answers: aSnap.docs.map((d) => d.data()),
        drafts: dSnap.docs.map((d) => d.data()),
        savedQuestions: sqSnap.docs.map((d) => d.data()),
        savedAnswers: saSnap.docs.map((d) => d.data()),
        collections: cSnap.docs.map((d) => d.data()),
      };
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.LIST, `users/${uid}`);
    }
  },
};

export const questionsApi = {
  home: async (): Promise<{
    featuredQuestion: QuestionCardItem | null;
    unansweredQuestions: QuestionCardItem[];
    wisdomFromStrangers: PerspectiveItem[];
    differentPerspective: PerspectiveItem | null;
    quietMoments: QuestionCardItem[];
  }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{
        featuredQuestion: QuestionCardItem | null;
        unansweredQuestions: QuestionCardItem[];
        wisdomFromStrangers: PerspectiveItem[];
        differentPerspective: PerspectiveItem | null;
        quietMoments: QuestionCardItem[];
      }>('/home');
      if (cached) return cached;
    }

    const uid = auth.currentUser?.uid ?? null;
    const ctx = await fetchUserContextSets(uid);

    let qDocs: DocumentData[] = [];
    let aDocs: DocumentData[] = [];
    try {
      const [qSnap, aSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, 'questions'),
            where('status', 'in', ['open', 'answered', 'archived']),
            limit(60)
          )
        ),
        getDocs(
          query(collection(db, 'answers'), where('status', '==', 'published'), limit(60))
        ),
      ]);
      qDocs = qSnap.docs.map((d) => d.data());
      aDocs = aSnap.docs.map((d) => d.data());
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{
          featuredQuestion: QuestionCardItem | null;
          unansweredQuestions: QuestionCardItem[];
          wisdomFromStrangers: PerspectiveItem[];
          differentPerspective: PerspectiveItem | null;
          quietMoments: QuestionCardItem[];
        }>('/home');
        if (cached) return cached;
        throw new ApiError('You appear to be offline right now. Reconnect to load fresh perspectives.', 503);
      }
      handleFirestoreError(error, OperationType.LIST, 'questions');
    }

    const publicQuestions = qDocs
      .filter(
        (q) =>
          (q.status === 'open' || q.status === 'answered') &&
          !q.isOneVoice &&
          !ctx.hiddenQuestionIds.has(String(q.id))
      )
      .map((q) => mapQuestionDoc(q, uid, ctx.savedQuestionIds))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const featuredQuestion =
      [...publicQuestions].sort(
        (a, b) => (b.engagementScore ?? 0) - (a.engagementScore ?? 0)
      )[0] ?? null;

    const unansweredQuestions = publicQuestions
      .filter((q) => q.answerCount === 0 && q.id !== featuredQuestion?.id)
      .slice(0, 4);

    const quietMoments = publicQuestions
      .filter(
        (q) =>
          q.id !== featuredQuestion?.id &&
          !unansweredQuestions.some((u) => u.id === q.id)
      )
      .slice(0, 4);

    const sortedAnswers = [...aDocs].sort(
      (a, b) => Number(b.qualityScore || 0) - Number(a.qualityScore || 0)
    );
    const wisdomFromStrangers = sortedAnswers
      .slice(0, 4)
      .map((a) => mapPerspectiveDoc(a, ctx.savedAnswerIds, ctx.userReactionsMap));

    const diffRaw =
      sortedAnswers.find(
        (a) =>
          a.answerType === 'Another Perspective' &&
          !wisdomFromStrangers.some((w) => w.id === a.id)
      ) ??
      sortedAnswers.find((a) => !wisdomFromStrangers.some((w) => w.id === a.id)) ??
      sortedAnswers[0] ??
      null;

    const differentPerspective = diffRaw
      ? mapPerspectiveDoc(diffRaw, ctx.savedAnswerIds, ctx.userReactionsMap)
      : null;

    const result = {
      featuredQuestion,
      unansweredQuestions,
      wisdomFromStrangers,
      differentPerspective,
      quietMoments,
    };
    void recordCacheableResponse('/home', result);
    return result;
  },

  explore: async (params: {
    category?: string;
    filter?: string;
    search?: string;
    sort?: string;
    page?: number;
    limit?: number;
  }): Promise<{
    questions: QuestionCardItem[];
    total: number;
    page: number;
    totalPages: number;
  }> => {
    const qs = new URLSearchParams();
    if (params.category) qs.set('category', params.category);
    if (params.filter) qs.set('filter', params.filter);
    if (params.search) qs.set('search', params.search);
    if (params.sort) qs.set('sort', params.sort);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    const cacheKey = `/questions?${qs.toString()}`;

    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{
        questions: QuestionCardItem[];
        total: number;
        page: number;
        totalPages: number;
      }>(cacheKey);
      if (cached) return cached;
    }

    const uid = auth.currentUser?.uid ?? null;
    const ctx = await fetchUserContextSets(uid);

    let docs: DocumentData[] = [];
    try {
      const snap = await getDocs(
        query(
          collection(db, 'questions'),
          where('status', 'in', ['open', 'answered', 'archived']),
          limit(100)
        )
      );
      docs = snap.docs.map((d) => d.data());
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{
          questions: QuestionCardItem[];
          total: number;
          page: number;
          totalPages: number;
        }>(cacheKey);
        if (cached) return cached;
        throw new ApiError('You appear to be offline right now. Reconnect to browse questions.', 503);
      }
      handleFirestoreError(error, OperationType.LIST, 'questions');
    }

    let items = docs
      .filter(
        (q) =>
          (q.status === 'open' || q.status === 'answered') &&
          !q.isOneVoice &&
          !ctx.hiddenQuestionIds.has(String(q.id))
      )
      .map((q) => mapQuestionDoc(q, uid, ctx.savedQuestionIds));

    if (params.category && params.category !== 'All') {
      const cat = params.category.toLowerCase();
      items = items.filter((q) => q.category.toLowerCase() === cat);
    }

    const filter = params.filter || 'all';
    if (filter === 'unanswered') {
      items = items.filter((q) => q.answerCount === 0);
    } else if (filter === 'advice') {
      items = items.filter((q) => q.questionType.toLowerCase().includes('advice'));
    } else if (filter === 'experiences') {
      items = items.filter(
        (q) =>
          q.questionType.toLowerCase().includes('experience') ||
          q.category === 'Experiences'
      );
    } else if (filter === 'relationships') {
      items = items.filter((q) => q.category.toLowerCase().includes('relationship'));
    } else if (filter === 'career') {
      items = items.filter((q) => q.category === 'Career');
    } else if (filter === 'growth') {
      items = items.filter((q) => q.category === 'Personal Growth');
    } else if (filter === 'decisions') {
      items = items.filter((q) => q.category === 'Decisions');
    }

    if (params.search && params.search.trim()) {
      const needle = params.search.trim().toLowerCase();
      items = items.filter(
        (q) =>
          q.title.toLowerCase().includes(needle) ||
          q.body.toLowerCase().includes(needle) ||
          q.category.toLowerCase().includes(needle) ||
          q.tags.some((t) => t.toLowerCase().includes(needle))
      );
    }

    const sort = params.sort || 'recent';
    if (sort === 'needs_answer') {
      items.sort(
        (a, b) =>
          a.answerCount - b.answerCount ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    } else if (sort === 'relevant') {
      items.sort((a, b) => (b.engagementScore ?? 0) - (a.engagementScore ?? 0));
    } else if (sort === 'random') {
      items.sort((a, b) => a.id.localeCompare(b.id));
    } else {
      items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    const pageSize = Math.max(1, params.limit || 10);
    const page = Math.max(1, params.page || 1);
    const total = items.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const paged = items.slice((page - 1) * pageSize, page * pageSize);

    const res = { questions: paged, total, page, totalPages };
    void recordCacheableResponse(cacheKey, res);
    return res;
  },

  getById: async (
    id: string
  ): Promise<{ question: QuestionCardItem; answers: AnswerItem[] }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{
        question: QuestionCardItem;
        answers: AnswerItem[];
      }>(`/questions/${id}`);
      if (cached) return cached;
    }

    const uid = auth.currentUser?.uid ?? null;
    const ctx = await fetchUserContextSets(uid);

    let qSnap;
    try {
      qSnap = await getDoc(doc(db, 'questions', id));
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{
          question: QuestionCardItem;
          answers: AnswerItem[];
        }>(`/questions/${id}`);
        if (cached) return cached;
        throw new ApiError('You appear to be offline and this question is not saved locally yet.', 503);
      }
      handleFirestoreError(error, OperationType.GET, `questions/${id}`);
    }

    if (!qSnap.exists()) {
      throw new ApiError('Question not found.', 404);
    }

    const qData = qSnap.data();
    const question = mapQuestionDoc(qData, uid, ctx.savedQuestionIds);

    let aDocs: DocumentData[] = [];
    try {
      const aSnap = await getDocs(
        query(
          collection(db, 'answers'),
          where('questionId', '==', id),
          where('status', '==', 'published'),
          limit(100)
        )
      );
      aDocs = aSnap.docs.map((d) => d.data());
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{
          question: QuestionCardItem;
          answers: AnswerItem[];
        }>(`/questions/${id}`);
        if (cached) return cached;
      } else {
        handleFirestoreError(error, OperationType.LIST, 'answers');
      }
    }

    const answers = aDocs
      .sort((a, b) => Number(b.qualityScore || 0) - Number(a.qualityScore || 0))
      .map((a) => mapAnswerDoc(a, uid, ctx.savedAnswerIds, ctx.userReactionsMap));

    const result = { question, answers };
    void recordCacheableResponse(`/questions/${id}`, result);
    return result;
  },

  create: async (payload: {
    title: string;
    body: string;
    category: string;
    questionType: string;
    tags: string[];
    isOneVoice?: boolean;
    draftId?: string;
  }): Promise<{
    question: QuestionCardItem;
    crisisDetected: boolean;
    crisisResources: CrisisResources | null;
  }> => {
    const user = requireSignedInUser();
    const uid = user.uid;

    const title = clampString(payload.title, BLUEPRINT_LIMITS.MAX_QUESTION_TITLE);
    const body = clampString(payload.body, BLUEPRINT_LIMITS.MAX_QUESTION_BODY);
    if (title.length < BLUEPRINT_LIMITS.MIN_QUESTION_TITLE) {
      throw new ApiError('Question title must be at least 10 characters.', 400);
    }

    const category = (QUESTION_CATEGORIES as readonly string[]).includes(payload.category)
      ? payload.category
      : 'Other';
    const questionType = (QUESTION_TYPES as readonly string[]).includes(payload.questionType)
      ? payload.questionType
      : 'I Need Perspective';
    const tags = sanitizeTags(payload.tags);

    const safety = analyzeContentSafety(title, body);
    if (!safety.allowed) {
      throw new ApiError(safety.reason || 'Content violates safety rules.', 400, safety.piiDetected);
    }

    const questionId = generateFirestoreId('q');
    const isOneVoice = Boolean(payload.isOneVoice);
    const batch = writeBatch(db);

    const qDoc = {
      id: questionId,
      authorId: uid,
      title,
      body,
      category,
      questionType,
      tags,
      status: 'open',
      isOneVoice,
      oneVoiceStatus: isOneVoice ? 'waiting' : 'none',
      flagged: safety.flagged,
      flagReason: clampString(safety.flagReason, 300),
      answerCount: 0,
      topAnswerPreview: '',
      topAnswerType: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    batch.set(doc(db, 'questions', questionId), qDoc);

    if (isOneVoice) {
      batch.set(doc(db, 'oneVoiceDeliveries', questionId), {
        id: questionId,
        questionId,
        askerId: uid,
        responderId: '',
        answerId: '',
        status: 'waiting',
        questionTitle: title,
        questionBody: body,
        questionCategory: category,
        questionType,
        answerBody: '',
        answerType: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    if (payload.draftId && BLUEPRINT_LIMITS.ID_PATTERN.test(payload.draftId)) {
      batch.delete(doc(db, 'users', uid, 'drafts', payload.draftId));
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.CREATE, `questions/${questionId}`);
    }

    const nowIso = new Date().toISOString();
    return {
      question: {
        id: questionId,
        title,
        body,
        category,
        questionType,
        tags,
        status: 'open',
        isOneVoice,
        oneVoiceStatus: isOneVoice ? 'waiting' : 'none',
        createdAt: nowIso,
        updatedAt: nowIso,
        closedAt: null,
        answerCount: 0,
        topAnswerPreview: null,
        topAnswerType: null,
        isOwner: true,
        isSaved: false,
        authorLabel: 'You (shown anonymously)',
      },
      crisisDetected: safety.crisisDetected,
      crisisResources: safety.crisisDetected ? CRISIS_RESOURCES : null,
    };
  },

  update: async (
    id: string,
    payload: {
      title?: string;
      body?: string;
      category?: string;
      questionType?: string;
      tags?: string[];
      status?: 'open' | 'answered' | 'archived';
    }
  ): Promise<{ question: QuestionCardItem }> => {
    requireSignedInUser();
    const updates: Record<string, unknown> = { updatedAt: serverTimestamp() };

    if (typeof payload.title === 'string') {
      const title = clampString(payload.title, BLUEPRINT_LIMITS.MAX_QUESTION_TITLE);
      if (title.length < BLUEPRINT_LIMITS.MIN_QUESTION_TITLE) {
        throw new ApiError('Question title must be at least 10 characters.', 400);
      }
      updates.title = title;
    }
    if (typeof payload.body === 'string') {
      updates.body = clampString(payload.body, BLUEPRINT_LIMITS.MAX_QUESTION_BODY);
    }
    if (payload.title !== undefined || payload.body !== undefined) {
      const safety = analyzeContentSafety(
        String(updates.title ?? ''),
        String(updates.body ?? '')
      );
      if (!safety.allowed) {
        throw new ApiError(safety.reason || 'Content violates safety rules.', 400, safety.piiDetected);
      }
    }
    if (payload.category && (QUESTION_CATEGORIES as readonly string[]).includes(payload.category)) {
      updates.category = payload.category;
    }
    if (payload.questionType && (QUESTION_TYPES as readonly string[]).includes(payload.questionType)) {
      updates.questionType = payload.questionType;
    }
    if (payload.tags) {
      updates.tags = sanitizeTags(payload.tags);
    }
    if (payload.status) {
      updates.status = payload.status;
      updates.closedAt = payload.status === 'archived' ? serverTimestamp() : null;
    }

    try {
      await updateDoc(doc(db, 'questions', id), updates);
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.UPDATE, `questions/${id}`);
    }

    const detail = await questionsApi.getById(id);
    return { question: detail.question };
  },

  remove: async (id: string): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'questions', id));
      batch.delete(doc(db, 'oneVoiceDeliveries', id));
      batch.delete(doc(db, 'users', uid, 'savedQuestions', id));
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.DELETE, `questions/${id}`);
    }
    return { ok: true };
  },

  hide: async (id: string): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const profile = await ensureUserProfile(user);
    const hidden = Array.from(
      new Set([...(profile.privacySettings.hiddenQuestionIds || []), id])
    ).slice(0, 200);
    await profileApi.update({
      privacySettings: {
        ...profile.privacySettings,
        hiddenQuestionIds: hidden,
      },
    });
    return { ok: true };
  },

  save: async (id: string): Promise<{ saved: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    let qSnap;
    try {
      qSnap = await getDoc(doc(db, 'questions', id));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.GET, `questions/${id}`);
    }
    if (!qSnap.exists()) throw new ApiError('Question not found.', 404);
    const q = qSnap.data();

    try {
      await setDoc(doc(db, 'users', uid, 'savedQuestions', id), {
        id,
        userId: uid,
        questionId: id,
        title: clampString(q.title, BLUEPRINT_LIMITS.MAX_QUESTION_TITLE),
        body: clampString(q.body, BLUEPRINT_LIMITS.MAX_QUESTION_BODY),
        category: clampString(q.category, 60),
        status: clampString(q.status, 30),
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(
        error,
        OperationType.CREATE,
        `users/${uid}/savedQuestions/${id}`
      );
    }
    return { saved: true };
  },

  unsave: async (id: string): Promise<{ saved: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      await deleteDoc(doc(db, 'users', uid, 'savedQuestions', id));
    } catch (error) {
      handleFirestoreOrOffline(
        error,
        OperationType.DELETE,
        `users/${uid}/savedQuestions/${id}`
      );
    }
    return { saved: false };
  },
};

export const answersApi = {
  create: async (
    questionId: string,
    payload: { body: string; answerType: string; parentAnswerId?: string }
  ): Promise<{
    answer: AnswerItem;
    crisisDetected: boolean;
    crisisResources: CrisisResources | null;
  }> => {
    const user = requireSignedInUser();
    const uid = user.uid;

    const body = clampString(payload.body, BLUEPRINT_LIMITS.MAX_ANSWER_BODY);
    if (body.length < BLUEPRINT_LIMITS.MIN_ANSWER_BODY) {
      throw new ApiError('Please share a thoughtful response of at least 20 characters.', 400);
    }

    const answerType = (ANSWER_TYPES as readonly string[]).includes(payload.answerType)
      ? payload.answerType
      : 'My Advice';

    const safety = analyzeContentSafety('', body);
    if (!safety.allowed) {
      throw new ApiError(safety.reason || 'Content violates safety rules.', 400, safety.piiDetected);
    }

    let qSnap;
    try {
      qSnap = await getDoc(doc(db, 'questions', questionId));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.GET, `questions/${questionId}`);
    }
    if (!qSnap.exists()) throw new ApiError('Question not found.', 404);

    const q = qSnap.data();
    if (q.status !== 'open' && q.status !== 'answered') {
      throw new ApiError('This question is closed to new answers.', 400);
    }
    if (q.isOneVoice && q.oneVoiceStatus !== 'waiting') {
      throw new ApiError('This One Voice question has already received its answer.', 400);
    }
    if (q.isOneVoice && q.authorId === uid) {
      throw new ApiError('Another stranger must provide the One Voice response.', 400);
    }

    const answerId = generateFirestoreId('ans');
    const qualityScore = computeAnswerQualityScore(
      String(q.title || ''),
      String(q.body || ''),
      body,
      answerType
    );

    const batch = writeBatch(db);
    batch.set(doc(db, 'answers', answerId), {
      id: answerId,
      questionId,
      questionAuthorId: String(q.authorId),
      questionTitle: clampString(q.title, BLUEPRINT_LIMITS.MAX_QUESTION_TITLE),
      questionCategory: clampString(q.category, 60),
      authorId: uid,
      parentAnswerId: clampString(payload.parentAnswerId, BLUEPRINT_LIMITS.MAX_ID_LENGTH),
      body,
      answerType,
      status: 'published',
      flagged: safety.flagged,
      flagReason: clampString(safety.flagReason, 300),
      qualityScore,
      reactionCounts: {},
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const nextCount = Number(q.answerCount || 0) + 1;
    batch.update(doc(db, 'questions', questionId), {
      answerCount: nextCount,
      status: 'answered',
      topAnswerPreview: clampString(body, 240),
      topAnswerType: clampString(answerType, 60),
      oneVoiceStatus: q.isOneVoice ? 'delivered' : 'none',
      updatedAt: serverTimestamp(),
    });

    if (q.isOneVoice) {
      batch.update(doc(db, 'oneVoiceDeliveries', questionId), {
        responderId: uid,
        answerId,
        answerBody: body,
        answerType,
        status: 'delivered',
        deliveredAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    if (q.authorId && q.authorId !== uid) {
      const notifId = generateFirestoreId('notif');
      batch.set(doc(db, 'users', String(q.authorId), 'notifications', notifId), {
        id: notifId,
        userId: String(q.authorId),
        senderId: uid,
        notificationType: q.isOneVoice ? 'one_voice_delivered' : 'answer_received',
        title: q.isOneVoice
          ? 'Your One Voice response has arrived'
          : 'A stranger shared a perspective',
        body: clampString(`On "${q.title}": ${body}`, 500),
        relatedQuestionId: questionId,
        relatedAnswerId: answerId,
        isRead: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.CREATE, `answers/${answerId}`);
    }

    const nowIso = new Date().toISOString();
    return {
      answer: {
        id: answerId,
        questionId,
        parentAnswerId: payload.parentAnswerId || null,
        body,
        answerType,
        createdAt: nowIso,
        updatedAt: nowIso,
        isOwner: true,
        isSaved: false,
        reactionCounts: {},
        userReactions: [],
        authorLabel: 'You (shown anonymously)',
        questionTitle: String(q.title || ''),
        questionCategory: String(q.category || ''),
      },
      crisisDetected: safety.crisisDetected,
      crisisResources: safety.crisisDetected ? CRISIS_RESOURCES : null,
    };
  },

  update: async (
    id: string,
    payload: { body?: string; answerType?: string }
  ): Promise<{ answer: AnswerItem }> => {
    const user = requireSignedInUser();
    const uid = user.uid;

    let aSnap;
    try {
      aSnap = await getDoc(doc(db, 'answers', id));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.GET, `answers/${id}`);
    }
    if (!aSnap.exists()) throw new ApiError('Answer not found.', 404);
    const existing = aSnap.data();

    const body =
      typeof payload.body === 'string'
        ? clampString(payload.body, BLUEPRINT_LIMITS.MAX_ANSWER_BODY)
        : String(existing.body);
    if (body.length < BLUEPRINT_LIMITS.MIN_ANSWER_BODY) {
      throw new ApiError('Please share at least 20 characters.', 400);
    }

    const answerType =
      payload.answerType && (ANSWER_TYPES as readonly string[]).includes(payload.answerType)
        ? payload.answerType
        : String(existing.answerType);

    const safety = analyzeContentSafety('', body);
    if (!safety.allowed) {
      throw new ApiError(safety.reason || 'Content violates safety rules.', 400, safety.piiDetected);
    }

    const qualityScore = computeAnswerQualityScore(
      String(existing.questionTitle || ''),
      '',
      body,
      answerType
    );

    try {
      await updateDoc(doc(db, 'answers', id), {
        body,
        answerType,
        qualityScore,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.UPDATE, `answers/${id}`);
    }

    const ctx = await fetchUserContextSets(uid);
    let updatedSnap;
    try {
      updatedSnap = await getDoc(doc(db, 'answers', id));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.GET, `answers/${id}`);
    }
    return {
      answer: mapAnswerDoc(
        updatedSnap.data() || existing,
        uid,
        ctx.savedAnswerIds,
        ctx.userReactionsMap
      ),
    };
  },

  remove: async (id: string): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'answers', id));
      batch.delete(doc(db, 'users', uid, 'savedAnswers', id));
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.DELETE, `answers/${id}`);
    }
    return { ok: true };
  },

  react: async (
    id: string,
    reactionType: string
  ): Promise<{
    active: boolean;
    reactionCounts: Record<string, number>;
    userReactions: string[];
  }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    if (!VALID_REACTION_IDS.has(reactionType)) {
      throw new ApiError('Invalid reaction type.', 400);
    }

    const reactionDocId = `${id}_${reactionType}`;
    const rxRef = doc(db, 'users', uid, 'reactions', reactionDocId);
    const ansRef = doc(db, 'answers', id);

    let rxSnap;
    let ansSnap;
    try {
      [rxSnap, ansSnap] = await Promise.all([getDoc(rxRef), getDoc(ansRef)]);
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.GET, `answers/${id}`);
    }

    if (!ansSnap.exists()) throw new ApiError('Answer not found.', 404);
    const currentCounts = mapReactionCounts(ansSnap.data().reactionCounts);
    const currentlyActive = rxSnap.exists();
    const nextCount = Math.max(
      0,
      (currentCounts[reactionType] ?? 0) + (currentlyActive ? -1 : 1)
    );
    const nextCounts = { ...currentCounts, [reactionType]: nextCount };
    if (nextCounts[reactionType] === 0) {
      delete nextCounts[reactionType];
    }

    const batch = writeBatch(db);
    if (currentlyActive) {
      batch.delete(rxRef);
    } else {
      batch.set(rxRef, {
        id: reactionDocId,
        userId: uid,
        answerId: id,
        reactionType,
        createdAt: serverTimestamp(),
      });
    }
    batch.update(ansRef, {
      reactionCounts: nextCounts,
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.WRITE, `answers/${id}`);
    }

    let rxListSnap;
    try {
      rxListSnap = await getDocs(
        query(
          collection(db, 'users', uid, 'reactions'),
          where('answerId', '==', id),
          limit(20)
        )
      );
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.LIST, `users/${uid}/reactions`);
    }
    const userReactions = rxListSnap.docs.map((d) => String(d.data().reactionType));

    return {
      active: !currentlyActive,
      reactionCounts: nextCounts,
      userReactions,
    };
  },

  save: async (id: string): Promise<{ saved: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    let aSnap;
    try {
      aSnap = await getDoc(doc(db, 'answers', id));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.GET, `answers/${id}`);
    }
    if (!aSnap.exists()) throw new ApiError('Answer not found.', 404);
    const a = aSnap.data();

    try {
      await setDoc(doc(db, 'users', uid, 'savedAnswers', id), {
        id,
        userId: uid,
        answerId: id,
        body: clampString(a.body, BLUEPRINT_LIMITS.MAX_ANSWER_BODY),
        answerType: clampString(a.answerType, 60),
        questionId: String(a.questionId),
        questionTitle: clampString(a.questionTitle, BLUEPRINT_LIMITS.MAX_QUESTION_TITLE),
        questionCategory: clampString(a.questionCategory, 60),
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(
        error,
        OperationType.CREATE,
        `users/${uid}/savedAnswers/${id}`
      );
    }
    return { saved: true };
  },

  unsave: async (id: string): Promise<{ saved: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      await deleteDoc(doc(db, 'users', uid, 'savedAnswers', id));
    } catch (error) {
      handleFirestoreOrOffline(
        error,
        OperationType.DELETE,
        `users/${uid}/savedAnswers/${id}`
      );
    }
    return { saved: false };
  },

  randomPerspective: async (
    excludeIds: string[]
  ): Promise<{ perspective: PerspectiveItem | null }> => {
    const cacheKey = `/wisdom/random?excludeIds=${encodeURIComponent(excludeIds.join(','))}`;
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{ perspective: PerspectiveItem | null }>(cacheKey);
      if (cached) return cached;
    }

    const uid = auth.currentUser?.uid ?? null;
    const ctx = await fetchUserContextSets(uid);

    let docs: DocumentData[] = [];
    try {
      const snap = await getDocs(
        query(collection(db, 'answers'), where('status', '==', 'published'), limit(60))
      );
      docs = snap.docs.map((d) => d.data());
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{ perspective: PerspectiveItem | null }>(cacheKey);
        if (cached) return cached;
        throw new ApiError('You appear to be offline right now. Reconnect to draw a new perspective.', 503);
      }
      handleFirestoreError(error, OperationType.LIST, 'answers');
    }

    const excludeSet = new Set(excludeIds);
    const pool = docs.filter((a) => !excludeSet.has(String(a.id)));
    const source = pool.length > 0 ? pool : docs;
    if (source.length === 0) return { perspective: null };

    const picked = source[Math.floor(Math.random() * source.length)];
    const result = {
      perspective: mapPerspectiveDoc(picked, ctx.savedAnswerIds, ctx.userReactionsMap),
    };
    void recordCacheableResponse(cacheKey, result);
    return result;
  },
};

export const myWisdomApi = {
  questions: async (): Promise<{ questions: QuestionCardItem[] }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{ questions: QuestionCardItem[] }>('/my/questions');
      if (cached) return cached;
    }
    const user = requireSignedInUser();
    const uid = user.uid;
    const ctx = await fetchUserContextSets(uid);
    try {
      const snap = await getDocs(
        query(collection(db, 'questions'), where('authorId', '==', uid), limit(100))
      );
      const questions = snap.docs
        .map((d) => mapQuestionDoc(d.data(), uid, ctx.savedQuestionIds))
        .filter((q) => q.status !== 'deleted')
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      const res = { questions };
      void recordCacheableResponse('/my/questions', res);
      return res;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{ questions: QuestionCardItem[] }>('/my/questions');
        if (cached) return cached;
      }
      handleFirestoreOrOffline(error, OperationType.LIST, 'questions');
    }
  },

  answers: async (): Promise<{ answers: AnswerItem[] }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{ answers: AnswerItem[] }>('/my/answers');
      if (cached) return cached;
    }
    const user = requireSignedInUser();
    const uid = user.uid;
    const ctx = await fetchUserContextSets(uid);
    try {
      const snap = await getDocs(
        query(collection(db, 'answers'), where('authorId', '==', uid), limit(100))
      );
      const answers = snap.docs
        .filter((d) => d.data().status !== 'deleted')
        .map((d) => mapAnswerDoc(d.data(), uid, ctx.savedAnswerIds, ctx.userReactionsMap))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      const res = { answers };
      void recordCacheableResponse('/my/answers', res);
      return res;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{ answers: AnswerItem[] }>('/my/answers');
        if (cached) return cached;
      }
      handleFirestoreOrOffline(error, OperationType.LIST, 'answers');
    }
  },

  responsesReceived: async (): Promise<{ responses: PerspectiveItem[] }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{ responses: PerspectiveItem[] }>(
        '/my/responses-received'
      );
      if (cached) return cached;
    }
    const user = requireSignedInUser();
    const uid = user.uid;
    const ctx = await fetchUserContextSets(uid);
    try {
      const snap = await getDocs(
        query(collection(db, 'answers'), where('questionAuthorId', '==', uid), limit(100))
      );
      const responses = snap.docs
        .filter((d) => d.data().status === 'published' && d.data().authorId !== uid)
        .map((d) => mapPerspectiveDoc(d.data(), ctx.savedAnswerIds, ctx.userReactionsMap))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      const res = { responses };
      void recordCacheableResponse('/my/responses-received', res);
      return res;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{ responses: PerspectiveItem[] }>(
          '/my/responses-received'
        );
        if (cached) return cached;
      }
      handleFirestoreOrOffline(error, OperationType.LIST, 'answers');
    }
  },

  oneVoice: async (): Promise<{
    myRequests: OneVoiceRequestItem[];
    waitingToAnswer: Array<{
      deliveryId: string;
      questionId: string;
      title: string;
      body: string;
      category: string;
      questionType: string;
      createdAt: string;
    }>;
  }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<Awaited<ReturnType<typeof myWisdomApi.oneVoice>>>(
        '/my/one-voice'
      );
      if (cached) return cached;
    }
    const user = requireSignedInUser();
    const uid = user.uid;

    try {
      const [mySnap, waitSnap] = await Promise.all([
        getDocs(
          query(collection(db, 'oneVoiceDeliveries'), where('askerId', '==', uid), limit(50))
        ),
        getDocs(
          query(collection(db, 'oneVoiceDeliveries'), where('status', '==', 'waiting'), limit(50))
        ),
      ]);

      const myRequests: OneVoiceRequestItem[] = mySnap.docs
        .map((d) => {
          const data = d.data();
          return {
            deliveryId: String(data.id),
            questionId: String(data.questionId),
            answerId: data.answerId ? String(data.answerId) : null,
            status: (data.status as OneVoiceRequestItem['status']) || 'waiting',
            deliveredAt: data.deliveredAt ? tsToIso(data.deliveredAt) : null,
            createdAt: tsToIso(data.createdAt),
            questionTitle: String(data.questionTitle || ''),
            questionCategory: String(data.questionCategory || 'Life'),
            answerBody: data.answerBody ? String(data.answerBody) : null,
            answerType: data.answerType ? String(data.answerType) : null,
          };
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const waitingToAnswer = waitSnap.docs
        .map((d) => d.data())
        .filter((data) => data.askerId !== uid)
        .map((data) => ({
          deliveryId: String(data.id),
          questionId: String(data.questionId),
          title: String(data.questionTitle || ''),
          body: String(data.questionBody || ''),
          category: String(data.questionCategory || 'Life'),
          questionType: String(data.questionType || 'I Need Perspective'),
          createdAt: tsToIso(data.createdAt),
        }))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const res = { myRequests, waitingToAnswer };
      void recordCacheableResponse('/my/one-voice', res);
      return res;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<Awaited<ReturnType<typeof myWisdomApi.oneVoice>>>(
          '/my/one-voice'
        );
        if (cached) return cached;
      }
      handleFirestoreOrOffline(error, OperationType.LIST, 'oneVoiceDeliveries');
    }
  },

  closeOneVoice: async (deliveryId: string): Promise<{ ok: boolean }> => {
    requireSignedInUser();
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'oneVoiceDeliveries', deliveryId), {
        status: 'closed',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'questions', deliveryId), {
        oneVoiceStatus: 'closed',
        status: 'archived',
        closedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.UPDATE, `oneVoiceDeliveries/${deliveryId}`);
    }
    return { ok: true };
  },

  drafts: async (): Promise<{ drafts: DraftItem[] }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{ drafts: DraftItem[] }>('/drafts');
      if (cached) return cached;
    }
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      const snap = await getDocs(query(collection(db, 'users', uid, 'drafts'), limit(50)));
      const drafts: DraftItem[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: String(data.id),
            title: String(data.title || ''),
            body: String(data.body || ''),
            category: String(data.category || 'Life'),
            questionType: String(data.questionType || 'I Need Perspective'),
            tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
            updatedAt: tsToIso(data.updatedAt),
          };
        })
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
      const res = { drafts };
      void recordCacheableResponse('/drafts', res);
      return res;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{ drafts: DraftItem[] }>('/drafts');
        if (cached) return cached;
      }
      handleFirestoreOrOffline(error, OperationType.LIST, `users/${uid}/drafts`);
    }
  },

  saveDraft: async (payload: Partial<DraftItem>): Promise<{ draft: DraftItem }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const draftId =
      payload.id && BLUEPRINT_LIMITS.ID_PATTERN.test(payload.id)
        ? payload.id
        : generateFirestoreId('draft');

    const title = clampString(payload.title, BLUEPRINT_LIMITS.MAX_QUESTION_TITLE);
    const body = clampString(payload.body, BLUEPRINT_LIMITS.MAX_QUESTION_BODY);
    const category = clampString(payload.category || 'Life', 60);
    const questionType = clampString(payload.questionType || 'I Need Perspective', 60);
    const tags = sanitizeTags(payload.tags);

    const draftRef = doc(db, 'users', uid, 'drafts', draftId);
    try {
      const existing = await getDoc(draftRef);
      if (existing.exists()) {
        await updateDoc(draftRef, {
          title,
          body,
          category,
          questionType,
          tags,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(draftRef, {
          id: draftId,
          userId: uid,
          title,
          body,
          category,
          questionType,
          tags,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.WRITE, `users/${uid}/drafts/${draftId}`);
    }

    return {
      draft: {
        id: draftId,
        title,
        body,
        category,
        questionType,
        tags,
        updatedAt: new Date().toISOString(),
      },
    };
  },

  deleteDraft: async (id: string): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      await deleteDoc(doc(db, 'users', uid, 'drafts', id));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.DELETE, `users/${uid}/drafts/${id}`);
    }
    return { ok: true };
  },
};

export const savedApi = {
  list: async (): Promise<{
    savedAnswers: Array<{
      savedId: string;
      savedAt: string;
      answerId: string;
      body: string;
      answerType: string;
      questionId: string;
      questionTitle: string;
      questionCategory: string;
    }>;
    savedQuestions: Array<{
      savedId: string;
      savedAt: string;
      questionId: string;
      title: string;
      body: string;
      category: string;
      status: string;
    }>;
    collections: CollectionItem[];
  }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<Awaited<ReturnType<typeof savedApi.list>>>('/saved');
      if (cached) return cached;
    }

    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      const [saSnap, sqSnap, colSnap] = await Promise.all([
        getDocs(query(collection(db, 'users', uid, 'savedAnswers'), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'savedQuestions'), limit(100))),
        getDocs(query(collection(db, 'users', uid, 'collections'), limit(50))),
      ]);

      const savedAnswers = saSnap.docs
        .map((d) => {
          const data = d.data();
          return {
            savedId: d.id,
            savedAt: tsToIso(data.createdAt),
            answerId: String(data.answerId),
            body: String(data.body || ''),
            answerType: String(data.answerType || ''),
            questionId: String(data.questionId || ''),
            questionTitle: String(data.questionTitle || ''),
            questionCategory: String(data.questionCategory || ''),
          };
        })
        .sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime());

      const savedQuestions = sqSnap.docs
        .map((d) => {
          const data = d.data();
          return {
            savedId: d.id,
            savedAt: tsToIso(data.createdAt),
            questionId: String(data.questionId),
            title: String(data.title || ''),
            body: String(data.body || ''),
            category: String(data.category || ''),
            status: String(data.status || 'open'),
          };
        })
        .sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime());

      const collections: CollectionItem[] = colSnap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: String(data.id),
            name: String(data.name || ''),
            description: String(data.description || ''),
            coverKey: (data.coverKey as CollectionItem['coverKey']) || 'lantern',
            createdAt: tsToIso(data.createdAt),
            answerIds: Array.isArray(data.answerIds) ? data.answerIds.map(String) : [],
          };
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const result = { savedAnswers, savedQuestions, collections };
      void recordCacheableResponse('/saved', result);
      return result;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<Awaited<ReturnType<typeof savedApi.list>>>('/saved');
        if (cached) return cached;
      }
      handleFirestoreOrOffline(error, OperationType.LIST, `users/${uid}/savedAnswers`);
    }
  },

  createCollection: async (payload: {
    name: string;
    description: string;
    coverKey: string;
  }): Promise<{ collection: CollectionItem }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const name = clampString(payload.name, BLUEPRINT_LIMITS.MAX_COLLECTION_NAME);
    if (name.length < BLUEPRINT_LIMITS.MIN_COLLECTION_NAME) {
      throw new ApiError('Collection name must be at least 2 characters.', 400);
    }
    const description = clampString(payload.description, BLUEPRINT_LIMITS.MAX_COLLECTION_DESC);
    const coverKey = (['lantern', 'horizon', 'harbor', 'sanctuary'] as const).includes(
      payload.coverKey as CollectionItem['coverKey']
    )
      ? (payload.coverKey as CollectionItem['coverKey'])
      : 'lantern';

    const colId = generateFirestoreId('col');
    try {
      await setDoc(doc(db, 'users', uid, 'collections', colId), {
        id: colId,
        userId: uid,
        name,
        description,
        coverKey,
        answerIds: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.CREATE, `users/${uid}/collections/${colId}`);
    }

    return {
      collection: {
        id: colId,
        name,
        description,
        coverKey,
        createdAt: new Date().toISOString(),
        answerIds: [],
      },
    };
  },

  deleteCollection: async (id: string): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      await deleteDoc(doc(db, 'users', uid, 'collections', id));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.DELETE, `users/${uid}/collections/${id}`);
    }
    return { ok: true };
  },

  addAnswerToCollection: async (
    collectionId: string,
    answerId: string
  ): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const colRef = doc(db, 'users', uid, 'collections', collectionId);
    try {
      const snap = await getDoc(colRef);
      if (!snap.exists()) throw new ApiError('Collection not found.', 404);
      const existingIds = Array.isArray(snap.data().answerIds)
        ? snap.data().answerIds.map(String)
        : [];
      const nextIds = Array.from(new Set([...existingIds, answerId])).slice(
        0,
        BLUEPRINT_LIMITS.MAX_COLLECTION_ANSWERS
      );
      await updateDoc(colRef, {
        answerIds: nextIds,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(
        error,
        OperationType.UPDATE,
        `users/${uid}/collections/${collectionId}`
      );
    }
    return { ok: true };
  },

  removeAnswerFromCollection: async (
    collectionId: string,
    answerId: string
  ): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const colRef = doc(db, 'users', uid, 'collections', collectionId);
    try {
      const snap = await getDoc(colRef);
      if (!snap.exists()) throw new ApiError('Collection not found.', 404);
      const existingIds: string[] = Array.isArray(snap.data().answerIds)
        ? snap.data().answerIds.map(String)
        : [];
      await updateDoc(colRef, {
        answerIds: existingIds.filter((id: string) => id !== answerId),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(
        error,
        OperationType.UPDATE,
        `users/${uid}/collections/${collectionId}`
      );
    }
    return { ok: true };
  },
};

export const notificationsApi = {
  list: async (): Promise<{ notifications: NotificationItem[]; unreadCount: number }> => {
    if (isOfflineNow()) {
      const cached = await readOfflineFallback<{
        notifications: NotificationItem[];
        unreadCount: number;
      }>('/notifications');
      if (cached) return cached;
    }
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      const snap = await getDocs(
        query(collection(db, 'users', uid, 'notifications'), limit(50))
      );
      const notifications: NotificationItem[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: String(data.id),
            notificationType: String(data.notificationType || 'answer_received'),
            title: String(data.title || ''),
            body: String(data.body || ''),
            relatedQuestionId: data.relatedQuestionId ? String(data.relatedQuestionId) : null,
            relatedAnswerId: data.relatedAnswerId ? String(data.relatedAnswerId) : null,
            readAt: data.isRead ? tsToIso(data.readAt || data.updatedAt) : null,
            createdAt: tsToIso(data.createdAt),
          };
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const unreadCount = notifications.filter((n) => !n.readAt).length;
      const res = { notifications, unreadCount };
      void recordCacheableResponse('/notifications', res);
      return res;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const cached = await readOfflineFallback<{
          notifications: NotificationItem[];
          unreadCount: number;
        }>('/notifications');
        if (cached) return cached;
      }
      handleFirestoreOrOffline(error, OperationType.LIST, `users/${uid}/notifications`);
    }
  },

  markRead: async (id: string): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      await updateDoc(doc(db, 'users', uid, 'notifications', id), {
        isRead: true,
        readAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(
        error,
        OperationType.UPDATE,
        `users/${uid}/notifications/${id}`
      );
    }
    return { ok: true };
  },

  readAll: async (): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      const snap = await getDocs(
        query(
          collection(db, 'users', uid, 'notifications'),
          where('isRead', '==', false),
          limit(50)
        )
      );
      if (!snap.empty) {
        const batch = writeBatch(db);
        snap.forEach((d) => {
          batch.update(d.ref, {
            isRead: true,
            readAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.UPDATE, `users/${uid}/notifications`);
    }
    return { ok: true };
  },

  clear: async (): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    try {
      const snap = await getDocs(
        query(collection(db, 'users', uid, 'notifications'), limit(100))
      );
      if (!snap.empty) {
        const batch = writeBatch(db);
        snap.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.DELETE, `users/${uid}/notifications`);
    }
    return { ok: true };
  },
};

export const moderationApi = {
  submitReport: async (payload: {
    contentType: 'question' | 'answer';
    contentId: string;
    reason: string;
    description?: string;
  }): Promise<{
    ok: boolean;
    reportId: string;
    showCrisisResources: boolean;
    crisisResources: CrisisResources | null;
  }> => {
    const user = requireSignedInUser();
    const uid = user.uid;
    const reportId = generateFirestoreId('rep');
    const reason = (REPORT_REASONS as readonly string[]).includes(payload.reason)
      ? payload.reason
      : 'Other';
    const contentId = BLUEPRINT_LIMITS.ID_PATTERN.test(payload.contentId)
      ? clampString(payload.contentId, BLUEPRINT_LIMITS.MAX_ID_LENGTH)
      : 'general-safety-report';

    try {
      await setDoc(doc(db, 'reports', reportId), {
        id: reportId,
        reporterId: uid,
        contentType: payload.contentType,
        contentId,
        reason,
        description: clampString(payload.description, BLUEPRINT_LIMITS.MAX_REPORT_DESC),
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.CREATE, `reports/${reportId}`);
    }

    const showCrisisResources = reason === 'Self-harm concerns';
    return {
      ok: true,
      reportId,
      showCrisisResources,
      crisisResources: showCrisisResources ? CRISIS_RESOURCES : null,
    };
  },

  status: async (): Promise<{
    isModerator: boolean;
    canClaimInitialModerator: boolean;
  }> => {
    const user = auth.currentUser;
    if (!user) return { isModerator: false, canClaimInitialModerator: false };
    const role = await resolveUserRole(user);
    return {
      isModerator: role === 'admin' || role === 'moderator',
      canClaimInitialModerator: false,
    };
  },

  claimInitial: async (): Promise<{ profile: UserProfile }> => {
    const user = requireSignedInUser();
    const profile = await ensureUserProfile(user);
    return { profile };
  },

  dashboard: async () => {
    requireSignedInUser();
    try {
      const [repSnap, flaggedSnap, histSnap] = await Promise.all([
        getDocs(query(collection(db, 'reports'), limit(100))),
        getDocs(query(collection(db, 'questions'), where('flagged', '==', true), limit(50))),
        getDocs(query(collection(db, 'moderationActions'), limit(100))),
      ]);

      const reports = await Promise.all(
        repSnap.docs.map(async (d) => {
          const r = d.data();
          let contentPreview = 'Content unavailable';
          let contentStatus = 'unknown';
          if (r.contentId && r.contentId !== 'general-safety-report') {
            const targetCol = r.contentType === 'answer' ? 'answers' : 'questions';
            const cSnap = await getDoc(doc(db, targetCol, String(r.contentId))).catch(() => null);
            if (cSnap?.exists()) {
              const cd = cSnap.data();
              contentPreview = String(cd.title || cd.body || 'Untitled').slice(0, 140);
              contentStatus = String(cd.status || 'open');
            }
          }
          return {
            id: String(r.id),
            contentType: (r.contentType === 'answer' ? 'answer' : 'question') as
              | 'question'
              | 'answer',
            contentId: String(r.contentId),
            reason: String(r.reason),
            description: String(r.description || ''),
            status: String(r.status || 'pending'),
            createdAt: tsToIso(r.createdAt),
            reviewedAt: r.reviewedAt ? tsToIso(r.reviewedAt) : null,
            contentPreview,
            contentStatus,
          };
        })
      );

      reports.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      const flaggedQuestions = flaggedSnap.docs.map((d) => {
        const q = d.data();
        return {
          id: String(q.id),
          title: String(q.title || ''),
          category: String(q.category || 'Other'),
          status: String(q.status || 'open'),
          createdAt: tsToIso(q.createdAt),
        };
      });

      const history = histSnap.docs
        .map((d) => {
          const h = d.data();
          return {
            id: String(h.id),
            contentType: String(h.contentType || 'question'),
            contentId: String(h.contentId || ''),
            action: String(h.action || ''),
            reason: String(h.reason || ''),
            createdAt: tsToIso(h.createdAt),
          };
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const pending = reports.filter((r) => r.status === 'pending').length;
      const reviewed = reports.filter((r) => r.status !== 'pending').length;

      return {
        stats: { pending, reviewed, flagged: flaggedQuestions.length },
        reports,
        flaggedQuestions,
        history,
      };
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.LIST, 'reports');
    }
  },

  takeAction: async (
    reportId: string,
    action: string,
    reason: string
  ): Promise<{ ok: boolean }> => {
    const user = requireSignedInUser();
    const uid = user.uid;

    let repSnap;
    try {
      repSnap = await getDoc(doc(db, 'reports', reportId));
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.GET, `reports/${reportId}`);
    }
    if (!repSnap.exists()) throw new ApiError('Report not found.', 404);
    const rep = repSnap.data();

    const batch = writeBatch(db);
    const safeAction = (
      ['hide', 'remove', 'restore', 'suspend_account', 'dismiss_report'] as const
    ).includes(action as 'hide')
      ? action
      : 'dismiss_report';

    const targetCol = rep.contentType === 'answer' ? 'answers' : 'questions';
    const targetId = String(rep.contentId);
    const targetRef = doc(db, targetCol, targetId);
    const targetSnap = await getDoc(targetRef).catch(() => null);

    if (targetSnap?.exists()) {
      if (safeAction === 'hide') {
        batch.update(targetRef, { status: 'hidden', updatedAt: serverTimestamp() });
      } else if (safeAction === 'remove') {
        batch.update(targetRef, { status: 'deleted', updatedAt: serverTimestamp() });
      } else if (safeAction === 'restore') {
        batch.update(targetRef, {
          status: rep.contentType === 'answer' ? 'published' : 'open',
          updatedAt: serverTimestamp(),
        });
      } else if (safeAction === 'suspend_account' && targetSnap.data()?.authorId) {
        const authorId = String(targetSnap.data()!.authorId);
        batch.update(doc(db, 'users', authorId), {
          accountStatus: 'suspended',
          updatedAt: serverTimestamp(),
        });
        batch.update(targetRef, { status: 'hidden', updatedAt: serverTimestamp() });
      }
    }

    batch.update(doc(db, 'reports', reportId), {
      status: safeAction === 'dismiss_report' ? 'dismissed' : 'reviewed',
      reviewedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const actionId = generateFirestoreId('mod');
    batch.set(doc(db, 'moderationActions', actionId), {
      id: actionId,
      moderatorId: uid,
      reportId,
      contentType: rep.contentType === 'answer' ? 'answer' : 'question',
      contentId: targetId,
      action: safeAction,
      reason: clampString(reason, BLUEPRINT_LIMITS.MAX_MOD_REASON),
      createdAt: serverTimestamp(),
    });

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreOrOffline(error, OperationType.WRITE, `reports/${reportId}`);
    }
    return { ok: true };
  },
};
