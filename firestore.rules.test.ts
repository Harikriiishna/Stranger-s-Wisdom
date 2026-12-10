/**
 * Phase 0 TDD Security Rules Test Suite for Stranger's Wisdom
 * Verifies all "Dirty Dozen" adversarial payloads return PERMISSION_DENIED
 * when executed against the Firebase Firestore Rules Unit Testing Emulator.
 *
 * Run with Firebase Emulator Suite:
 *   npx firebase emulators:exec --only firestore "npx tsx firestore.rules.test.ts"
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, query, setDoc, updateDoc, serverTimestamp, Timestamp } from 'firebase/firestore';

const PROJECT_ID = 'strangers-wisdom-rules-test';

async function runSecurityTests() {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const testEnv: RulesTestEnvironment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules },
  });

  const aliceId = 'alice_uid_001';
  const bobId = 'bob_uid_002';

  const aliceCtx = testEnv.authenticatedContext(aliceId, {
    email: 'alice@example.com',
    email_verified: true,
  });
  const bobCtx = testEnv.authenticatedContext(bobId, {
    email: 'bob@example.com',
    email_verified: true,
  });
  const spoofAdminCtx = testEnv.authenticatedContext('spoof_uid', {
    email: 'harikrishnareddy2801@gmail.com',
    email_verified: false,
  });

  const validProfile = (uid: string, email: string) => ({
    id: uid,
    email,
    authProvider: 'google',
    privateAlias: 'Quiet Listener',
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
    theme: 'social-pulse',
    accountStatus: 'active',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // Seed baseline valid docs via securityRulesDisabled
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', aliceId), {
      ...validProfile(aliceId, 'alice@example.com'),
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'questions', 'q_open_1'), {
      id: 'q_open_1',
      authorId: aliceId,
      title: 'How do you start over in a completely new city?',
      body: 'Moving next month and feeling uncertain.',
      category: 'Life',
      questionType: 'I Need Advice',
      tags: ['moving', 'change'],
      status: 'open',
      isOneVoice: false,
      oneVoiceStatus: 'none',
      flagged: false,
      flagReason: '',
      answerCount: 0,
      topAnswerPreview: '',
      topAnswerType: '',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'questions', 'q_hidden_1'), {
      id: 'q_hidden_1',
      authorId: bobId,
      title: 'Hidden moderation question example',
      body: 'Hidden body content',
      category: 'Other',
      questionType: 'I Need Advice',
      tags: [],
      status: 'hidden',
      isOneVoice: false,
      oneVoiceStatus: 'none',
      flagged: true,
      flagReason: 'Moderator hidden',
      answerCount: 0,
      topAnswerPreview: '',
      topAnswerType: '',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'oneVoiceDeliveries', 'ov_closed_1'), {
      id: 'ov_closed_1',
      questionId: 'q_open_1',
      askerId: aliceId,
      responderId: bobId,
      answerId: 'a_1',
      status: 'closed',
      questionTitle: 'How do you start over in a completely new city?',
      questionBody: 'Moving next month.',
      questionCategory: 'Life',
      questionType: 'I Need Advice',
      answerBody: 'Take one small walk each morning until streets feel familiar.',
      answerType: 'My Advice',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'reports', 'rep_1'), {
      id: 'rep_1',
      reporterId: bobId,
      contentType: 'question',
      contentId: 'q_open_1',
      reason: 'Spam',
      description: 'Testing report isolation',
      status: 'pending',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
  });

  // 1. Shadow Field Injection (isAdmin / role)
  await assertFails(
    setDoc(doc(bobCtx.firestore(), 'users', bobId), {
      ...validProfile(bobId, 'bob@example.com'),
      role: 'admin',
      isAdmin: true,
    })
  );

  // 2. Email Spoofing Admin Bypass (email_verified: false)
  await assertFails(getDoc(doc(spoofAdminCtx.firestore(), 'users', aliceId)));

  // 3. Cross-User PII Read
  await assertFails(getDoc(doc(bobCtx.firestore(), 'users', aliceId)));

  // 4. Identity Spoofing on Question Create
  await assertFails(
    setDoc(doc(bobCtx.firestore(), 'questions', 'q_spoof'), {
      id: 'q_spoof',
      authorId: aliceId,
      title: 'Spoofed authorship question title',
      body: 'Attempting to impersonate Alice.',
      category: 'Life',
      questionType: 'I Need Advice',
      tags: [],
      status: 'open',
      isOneVoice: false,
      oneVoiceStatus: 'none',
      flagged: false,
      flagReason: '',
      answerCount: 0,
      topAnswerPreview: '',
      topAnswerType: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 5. Orphan Answer Creation
  await assertFails(
    setDoc(doc(bobCtx.firestore(), 'answers', 'ans_orphan'), {
      id: 'ans_orphan',
      questionId: 'nonexistent_q',
      questionAuthorId: aliceId,
      questionTitle: 'Ghost question',
      questionCategory: 'Life',
      authorId: bobId,
      parentAnswerId: '',
      body: 'This answer points to a nonexistent parent question.',
      answerType: 'My Advice',
      status: 'published',
      flagged: false,
      flagReason: '',
      qualityScore: 60,
      reactionCounts: {},
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 6. Question Author Spoofing on Answer
  await assertFails(
    setDoc(doc(bobCtx.firestore(), 'answers', 'ans_bad_qauthor'), {
      id: 'ans_bad_qauthor',
      questionId: 'q_open_1',
      questionAuthorId: bobId,
      questionTitle: 'How do you start over in a completely new city?',
      questionCategory: 'Life',
      authorId: bobId,
      parentAnswerId: '',
      body: 'This answer tries to spoof questionAuthorId to hijack notifications.',
      answerType: 'My Advice',
      status: 'published',
      flagged: false,
      flagReason: '',
      qualityScore: 60,
      reactionCounts: {},
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 7. Update-Gap / Value Poisoning (> 220 char title)
  await assertFails(
    updateDoc(doc(aliceCtx.firestore(), 'questions', 'q_open_1'), {
      title: 'A'.repeat(250),
      updatedAt: serverTimestamp(),
    })
  );

  // 8. Terminal State Bypass on Closed OneVoiceDelivery
  await assertFails(
    updateDoc(doc(bobCtx.firestore(), 'oneVoiceDeliveries', 'ov_closed_1'), {
      status: 'delivered',
      updatedAt: serverTimestamp(),
    })
  );

  // 9. Path ID Poisoning
  await assertFails(
    setDoc(doc(bobCtx.firestore(), 'questions', 'invalid id with spaces and !'), {
      id: 'invalid id with spaces and !',
      authorId: bobId,
      title: 'Valid length title for poisoned path test',
      body: '',
      category: 'Life',
      questionType: 'I Need Advice',
      tags: [],
      status: 'open',
      isOneVoice: false,
      oneVoiceStatus: 'none',
      flagged: false,
      flagReason: '',
      answerCount: 0,
      topAnswerPreview: '',
      topAnswerType: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 10. Denial-of-Wallet Array Explosion (> 5 tags)
  await assertFails(
    setDoc(doc(bobCtx.firestore(), 'questions', 'q_tags_overflow'), {
      id: 'q_tags_overflow',
      authorId: bobId,
      title: 'Valid title with too many tags attached',
      body: '',
      category: 'Life',
      questionType: 'I Need Advice',
      tags: ['t1', 't2', 't3', 't4', 't5', 't6', 't7'],
      status: 'open',
      isOneVoice: false,
      oneVoiceStatus: 'none',
      flagged: false,
      flagReason: '',
      answerCount: 0,
      topAnswerPreview: '',
      topAnswerType: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 11. Backdated Timestamp Spoofing
  await assertFails(
    setDoc(doc(bobCtx.firestore(), 'questions', 'q_backdated'), {
      id: 'q_backdated',
      authorId: bobId,
      title: 'Valid title attempting to backdate createdAt',
      body: '',
      category: 'Life',
      questionType: 'I Need Advice',
      tags: [],
      status: 'open',
      isOneVoice: false,
      oneVoiceStatus: 'none',
      flagged: false,
      flagReason: '',
      answerCount: 0,
      topAnswerPreview: '',
      topAnswerType: '',
      createdAt: Timestamp.fromDate(new Date('2020-01-01T00:00:00Z')),
      updatedAt: serverTimestamp(),
    })
  );

  // 12. Blanket List Scraping of Reports & Hidden Questions
  await assertFails(getDocs(query(collection(aliceCtx.firestore(), 'reports'))));
  await assertFails(getDocs(query(collection(aliceCtx.firestore(), 'questions'))));

  // Verify legitimate owner read succeeds
  await assertSucceeds(getDoc(doc(aliceCtx.firestore(), 'users', aliceId)));

  await testEnv.cleanup();
  assert.ok(true, 'All Dirty Dozen security invariants verified.');
}

void runSecurityTests();
