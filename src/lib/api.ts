import {
  answersApi,
  ApiError,
  authApi,
  moderationApi,
  myWisdomApi,
  notificationsApi,
  profileApi,
  questionsApi,
  savedApi,
} from './firestoreApi';

export {
  answersApi,
  ApiError,
  authApi,
  moderationApi,
  myWisdomApi,
  notificationsApi,
  profileApi,
  questionsApi,
  savedApi,
};

export function getApiOrigin(): string {
  const configured = (import.meta.env.VITE_API_ORIGIN || '').trim();
  return configured ? configured.replace(/\/+$/, '') : '';
}

async function serverApiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'StrangersWisdom',
    ...(options.headers as Record<string, string> | undefined),
  };

  let res: Response;
  try {
    res = await fetch(`${getApiOrigin()}/api${path}`, {
      ...options,
      headers,
      credentials: 'include',
      signal: options.signal ?? AbortSignal.timeout(20000),
    });
  } catch {
    throw new ApiError(
      'Unable to reach the server. Please check your connection and try again.',
      0
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      data?.error || 'Something went wrong. Try again.',
      res.status
    );
  }
  return data as T;
}

export const semgrepApi = {
  rules: () =>
    serverApiRequest<{
      builtinRules: import('./semgrepEngine').SemgrepRule[];
      workspaceRules: import('./semgrepEngine').SemgrepRule[];
      workspaceConfigExists: boolean;
      workspaceParseErrors: string[];
    }>('/semgrep/rules'),
  scan: (payload: {
    code: string;
    filename?: string;
    language?: string;
    ruleYaml?: string;
    includeBuiltinSecrets?: boolean;
    includeBuiltinDefaults?: boolean;
  }) =>
    serverApiRequest<{
      findings: import('./semgrepEngine').SemgrepFinding[];
      summary: import('./semgrepEngine').SemgrepScanSummary;
      parseErrors: string[];
      sarif: Record<string, unknown>;
    }>('/semgrep/scan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  autofix: (payload: {
    code: string;
    findings: Array<{
      ruleId: string;
      startOffset: number;
      endOffset: number;
      fixSuggestion?: string;
    }>;
    targetRuleId?: string;
  }) =>
    serverApiRequest<{ fixedCode: string; appliedCount: number }>('/semgrep/autofix', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  scanWorkspace: (payload?: { ruleYaml?: string; includeWorkspaceRules?: boolean }) =>
    serverApiRequest<{
      findings: import('./semgrepEngine').SemgrepFinding[];
      summary: import('./semgrepEngine').SemgrepScanSummary;
      parseErrors: string[];
      sarif: Record<string, unknown>;
      scannedFiles: string[];
    }>('/semgrep/scan-workspace', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
};
