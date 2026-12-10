import { ANSWER_TYPES, CRISIS_RESOURCES, QUESTION_CATEGORIES, QUESTION_TYPES, REACTION_TYPES, REPORT_REASONS } from '../server/constants';

export { ANSWER_TYPES, CRISIS_RESOURCES, QUESTION_CATEGORIES, QUESTION_TYPES, REACTION_TYPES, REPORT_REASONS };

export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  MAX_ID_LENGTH: 128,
  MIN_QUESTION_TITLE: 10,
  MAX_QUESTION_TITLE: 220,
  MAX_QUESTION_BODY: 3000,
  MAX_TAGS: 5,
  MAX_TAG_LENGTH: 40,
  MIN_ANSWER_BODY: 20,
  MAX_ANSWER_BODY: 4000,
  MIN_ALIAS: 2,
  MAX_ALIAS: 40,
  MIN_COLLECTION_NAME: 2,
  MAX_COLLECTION_NAME: 80,
  MAX_COLLECTION_DESC: 300,
  MAX_COLLECTION_ANSWERS: 100,
  MAX_REPORT_DESC: 1000,
  MAX_MOD_REASON: 500,
} as const;

export interface SafetyAnalysisResult {
  allowed: boolean;
  reason?: string;
  flagged: boolean;
  flagReason?: string;
  crisisDetected: boolean;
  piiDetected: boolean;
}

const SELF_HARM_PATTERNS = [
  /\b(kill myself|end my life|suicide|want to die|hurt myself|self[- ]?harm|cutting myself|overdose)\b/i,
];

const SEVERE_ABUSE_PATTERNS = [
  /\b(kys|kill yourself|go die|i will kill you|bomb threat|doxx)\b/i,
];

const SPAM_PATTERNS = [
  /(?:https?:\/\/\S+\s*){3,}/i,
  /\b(buy now|crypto giveaway|whatsapp me|telegram me|click here for free|earn \$[0-9]+ daily)\b/i,
  /(.)\1{10,}/,
];

const PII_PATTERNS = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4})\b/,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /\bpassword\s*[:=]\s*\S+/i,
];

export function analyzeContentSafety(
  title: string,
  body: string
): SafetyAnalysisResult {
  const combined = `${title}\n${body}`.trim();

  for (const pattern of SEVERE_ABUSE_PATTERNS) {
    if (pattern.test(combined)) {
      return {
        allowed: false,
        reason:
          'This message contains harmful or threatening language and cannot be published.',
        flagged: true,
        flagReason: 'Harassment or threats detected',
        crisisDetected: false,
        piiDetected: false,
      };
    }
  }

  for (const pattern of SPAM_PATTERNS) {
    if (pattern.test(combined)) {
      return {
        allowed: false,
        reason:
          'This submission looks like automated spam or promotional content.',
        flagged: true,
        flagReason: 'Spam pattern detected',
        crisisDetected: false,
        piiDetected: false,
      };
    }
  }

  for (const pattern of PII_PATTERNS) {
    if (pattern.test(combined)) {
      return {
        allowed: false,
        reason:
          'Please avoid sharing phone numbers, email addresses, passwords, or personally identifying information.',
        flagged: false,
        crisisDetected: false,
        piiDetected: true,
      };
    }
  }

  let crisisDetected = false;
  for (const pattern of SELF_HARM_PATTERNS) {
    if (pattern.test(combined)) {
      crisisDetected = true;
      break;
    }
  }

  return {
    allowed: true,
    flagged: crisisDetected,
    flagReason: crisisDetected ? 'Self-harm concern flagged for care review' : '',
    crisisDetected,
    piiDetected: false,
  };
}

export function computeAnswerQualityScore(
  questionTitle: string,
  questionBody: string,
  answerBody: string,
  answerType: string
): number {
  const words = answerBody
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const wordCount = words.length;

  let score = 35;

  if (wordCount >= 18) score += 15;
  if (wordCount >= 40) score += 15;
  if (wordCount >= 80) score += 10;

  const sentences = answerBody.split(/[.!?]+/).filter((s) => s.trim().length > 8);
  if (sentences.length >= 2) score += 10;

  const qTokens = new Set(
    `${questionTitle} ${questionBody}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4)
  );
  let overlap = 0;
  for (const w of words) {
    const clean = w.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (qTokens.has(clean)) overlap++;
  }
  if (overlap >= 1) score += 5;
  if (overlap >= 3) score += 5;

  if (answerType === 'I Experienced This' || answerType === 'Another Perspective') {
    score += 5;
  }

  return Math.min(100, Math.max(10, score));
}

export function clampString(value: string | undefined | null, maxLen: number): string {
  return String(value ?? '').trim().slice(0, maxLen);
}

export function sanitizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const cleaned: string[] = [];
  for (const t of tags) {
    const val = clampString(t, BLUEPRINT_LIMITS.MAX_TAG_LENGTH);
    if (val && !cleaned.includes(val)) {
      cleaned.push(val);
    }
    if (cleaned.length >= BLUEPRINT_LIMITS.MAX_TAGS) break;
  }
  return cleaned;
}

export function generateFirestoreId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${rand}`.slice(0, BLUEPRINT_LIMITS.MAX_ID_LENGTH);
}
