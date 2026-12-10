import {
  clearWorkspaceAccessToken,
  getWorkspaceAccessToken,
} from './firebase';

export class WorkspaceApiError extends Error {
  status: number;
  requiresReauth: boolean;

  constructor(message: string, status: number, requiresReauth = false) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.requiresReauth = requiresReauth;
  }
}

async function workspaceFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = getWorkspaceAccessToken();
  if (!token) {
    throw new WorkspaceApiError(
      'Please sign in with Google to access Calendar, Tasks, and Forms.',
      401,
      true
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(init.headers as Record<string, string> | undefined),
  };

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(20000),
    });
  } catch {
    throw new WorkspaceApiError(
      'Unable to reach Google Workspace right now. Check your network connection and try again.',
      0,
      false
    );
  }

  if (res.status === 204) {
    return {} as T;
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const apiMsg =
      data?.error?.message ||
      data?.error_description ||
      `Google Workspace request failed (${res.status}).`;

    if (res.status === 401 || res.status === 403) {
      if (res.status === 401) {
        clearWorkspaceAccessToken();
      }
      throw new WorkspaceApiError(apiMsg, res.status, true);
    }
    throw new WorkspaceApiError(apiMsg, res.status, false);
  }

  return data as T;
}

// ============================================================================
// Google Calendar API (calendar.googleapis.com/calendar/v3)
// ============================================================================

export interface WorkspaceCalendar {
  id: string;
  summary: string;
  description?: string;
  primary?: boolean;
  accessRole?: string;
  timeZone?: string;
  backgroundColor?: string;
}

export interface WorkspaceCalendarEvent {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  status?: string;
  start?: {
    dateTime?: string;
    date?: string;
    timeZone?: string;
  };
  end?: {
    dateTime?: string;
    date?: string;
    timeZone?: string;
  };
  attendees?: Array<{ email: string; displayName?: string; responseStatus?: string }>;
}

export const calendarWorkspaceApi = {
  listCalendars: async (): Promise<WorkspaceCalendar[]> => {
    const data = await workspaceFetch<{ items?: WorkspaceCalendar[] }>(
      'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=50'
    );
    return data.items ?? [];
  },

  listEvents: async (params: {
    calendarId: string;
    timeMin?: string;
    timeMax?: string;
    q?: string;
    maxResults?: number;
  }): Promise<WorkspaceCalendarEvent[]> => {
    const safeCalId = encodeURIComponent(params.calendarId.trim() || 'primary');
    const search = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(params.maxResults ?? 40),
    });
    if (params.timeMin) search.set('timeMin', params.timeMin);
    if (params.timeMax) search.set('timeMax', params.timeMax);
    if (params.q?.trim()) search.set('q', params.q.trim());

    const data = await workspaceFetch<{ items?: WorkspaceCalendarEvent[] }>(
      `https://www.googleapis.com/calendar/v3/calendars/${safeCalId}/events?${search.toString()}`
    );
    return data.items ?? [];
  },

  createEvent: async (
    calendarId: string,
    payload: {
      summary: string;
      description?: string;
      location?: string;
      startIso: string;
      endIso: string;
    }
  ): Promise<WorkspaceCalendarEvent> => {
    const safeCalId = encodeURIComponent(calendarId.trim() || 'primary');
    return workspaceFetch<WorkspaceCalendarEvent>(
      `https://www.googleapis.com/calendar/v3/calendars/${safeCalId}/events`,
      {
        method: 'POST',
        body: JSON.stringify({
          summary: payload.summary.trim(),
          description: payload.description?.trim() || undefined,
          location: payload.location?.trim() || undefined,
          start: { dateTime: payload.startIso },
          end: { dateTime: payload.endIso },
        }),
      }
    );
  },

  updateEvent: async (
    calendarId: string,
    eventId: string,
    payload: {
      summary: string;
      description?: string;
      location?: string;
      startIso?: string;
      endIso?: string;
    }
  ): Promise<WorkspaceCalendarEvent> => {
    const safeCalId = encodeURIComponent(calendarId.trim() || 'primary');
    const safeEventId = encodeURIComponent(eventId.trim());
    const body: Record<string, unknown> = {
      summary: payload.summary.trim(),
      description: payload.description?.trim() ?? '',
      location: payload.location?.trim() ?? '',
    };
    if (payload.startIso && payload.endIso) {
      body.start = { dateTime: payload.startIso };
      body.end = { dateTime: payload.endIso };
    }
    return workspaceFetch<WorkspaceCalendarEvent>(
      `https://www.googleapis.com/calendar/v3/calendars/${safeCalId}/events/${safeEventId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    );
  },

  deleteEvent: async (calendarId: string, eventId: string): Promise<void> => {
    const safeCalId = encodeURIComponent(calendarId.trim() || 'primary');
    const safeEventId = encodeURIComponent(eventId.trim());
    await workspaceFetch<void>(
      `https://www.googleapis.com/calendar/v3/calendars/${safeCalId}/events/${safeEventId}`,
      { method: 'DELETE' }
    );
  },
};

// ============================================================================
// Google Tasks API (tasks.googleapis.com/tasks/v1)
// ============================================================================

export interface WorkspaceTaskList {
  id: string;
  title: string;
  updated?: string;
}

export interface WorkspaceTask {
  id: string;
  title: string;
  notes?: string;
  status: 'needsAction' | 'completed';
  due?: string;
  completed?: string;
  updated?: string;
}

export const tasksWorkspaceApi = {
  listTaskLists: async (): Promise<WorkspaceTaskList[]> => {
    const data = await workspaceFetch<{ items?: WorkspaceTaskList[] }>(
      'https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=50'
    );
    return data.items ?? [];
  },

  createTaskList: async (title: string): Promise<WorkspaceTaskList> => {
    return workspaceFetch<WorkspaceTaskList>(
      'https://tasks.googleapis.com/tasks/v1/users/@me/lists',
      {
        method: 'POST',
        body: JSON.stringify({ title: title.trim() }),
      }
    );
  },

  listTasks: async (
    taskListId: string,
    showCompleted = true
  ): Promise<WorkspaceTask[]> => {
    const safeListId = encodeURIComponent(taskListId.trim());
    const search = new URLSearchParams({
      maxResults: '100',
      showCompleted: showCompleted ? 'true' : 'false',
      showHidden: showCompleted ? 'true' : 'false',
    });
    const data = await workspaceFetch<{ items?: WorkspaceTask[] }>(
      `https://tasks.googleapis.com/tasks/v1/lists/${safeListId}/tasks?${search.toString()}`
    );
    return data.items ?? [];
  },

  createTask: async (
    taskListId: string,
    payload: { title: string; notes?: string; dueIso?: string }
  ): Promise<WorkspaceTask> => {
    const safeListId = encodeURIComponent(taskListId.trim());
    return workspaceFetch<WorkspaceTask>(
      `https://tasks.googleapis.com/tasks/v1/lists/${safeListId}/tasks`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: payload.title.trim(),
          notes: payload.notes?.trim() || undefined,
          due: payload.dueIso || undefined,
        }),
      }
    );
  },

  updateTask: async (
    taskListId: string,
    taskId: string,
    payload: {
      title?: string;
      notes?: string;
      status?: 'needsAction' | 'completed';
      dueIso?: string | null;
    }
  ): Promise<WorkspaceTask> => {
    const safeListId = encodeURIComponent(taskListId.trim());
    const safeTaskId = encodeURIComponent(taskId.trim());
    const body: Record<string, unknown> = {};
    if (payload.title !== undefined) body.title = payload.title.trim();
    if (payload.notes !== undefined) body.notes = payload.notes.trim();
    if (payload.status !== undefined) {
      body.status = payload.status;
      if (payload.status === 'needsAction') {
        body.completed = null;
      }
    }
    if (payload.dueIso !== undefined) {
      body.due = payload.dueIso;
    }
    return workspaceFetch<WorkspaceTask>(
      `https://tasks.googleapis.com/tasks/v1/lists/${safeListId}/tasks/${safeTaskId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    );
  },

  deleteTask: async (taskListId: string, taskId: string): Promise<void> => {
    const safeListId = encodeURIComponent(taskListId.trim());
    const safeTaskId = encodeURIComponent(taskId.trim());
    await workspaceFetch<void>(
      `https://tasks.googleapis.com/tasks/v1/lists/${safeListId}/tasks/${safeTaskId}`,
      { method: 'DELETE' }
    );
  },
};

// ============================================================================
// Google Forms API (forms.googleapis.com/v1) + Drive Forms discovery
// ============================================================================

export interface DriveFormSummary {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface WorkspaceFormItem {
  itemId?: string;
  title?: string;
  description?: string;
  questionItem?: {
    question?: {
      questionId?: string;
      required?: boolean;
      textQuestion?: { paragraph?: boolean };
      choiceQuestion?: {
        type?: 'RADIO' | 'CHECKBOX' | 'DROP_DOWN';
        options?: Array<{ value?: string }>;
      };
      scaleQuestion?: {
        low?: number;
        high?: number;
        lowLabel?: string;
        highLabel?: string;
      };
    };
  };
}

export interface WorkspaceForm {
  formId: string;
  info?: {
    title?: string;
    documentTitle?: string;
    description?: string;
  };
  responderUri?: string;
  items?: WorkspaceFormItem[];
}

export interface WorkspaceFormResponse {
  responseId: string;
  createTime?: string;
  lastSubmittedTime?: string;
  respondentEmail?: string;
  answers?: Record<
    string,
    {
      questionId?: string;
      textAnswers?: {
        answers?: Array<{ value?: string }>;
      };
    }
  >;
}

export function extractFormIdFromInput(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/\/forms\/d\/([a-zA-Z0-9_-]+)/);
  if (match && match[1]) return match[1];
  return trimmed;
}

export const formsWorkspaceApi = {
  listUserForms: async (): Promise<DriveFormSummary[]> => {
    const search = new URLSearchParams({
      q: "mimeType='application/vnd.google-apps.form' and trashed=false",
      fields: 'files(id,name,modifiedTime,webViewLink)',
      orderBy: 'modifiedTime desc',
      pageSize: '25',
    });
    const data = await workspaceFetch<{ files?: DriveFormSummary[] }>(
      `https://www.googleapis.com/drive/v3/files?${search.toString()}`
    );
    return data.files ?? [];
  },

  getForm: async (formId: string): Promise<WorkspaceForm> => {
    const safeFormId = encodeURIComponent(extractFormIdFromInput(formId));
    return workspaceFetch<WorkspaceForm>(
      `https://forms.googleapis.com/v1/forms/${safeFormId}`
    );
  },

  listResponses: async (formId: string): Promise<WorkspaceFormResponse[]> => {
    const safeFormId = encodeURIComponent(extractFormIdFromInput(formId));
    const data = await workspaceFetch<{ responses?: WorkspaceFormResponse[] }>(
      `https://forms.googleapis.com/v1/forms/${safeFormId}/responses`
    );
    return data.responses ?? [];
  },

  createForm: async (payload: {
    title: string;
    documentTitle?: string;
  }): Promise<WorkspaceForm> => {
    return workspaceFetch<WorkspaceForm>(
      'https://forms.googleapis.com/v1/forms',
      {
        method: 'POST',
        body: JSON.stringify({
          info: {
            title: payload.title.trim(),
            documentTitle: (payload.documentTitle || payload.title).trim(),
          },
        }),
      }
    );
  },

  addQuestionItem: async (
    formId: string,
    payload: {
      title: string;
      required?: boolean;
      kind: 'short_text' | 'paragraph' | 'multiple_choice';
      choices?: string[];
      locationIndex?: number;
    }
  ): Promise<void> => {
    const safeFormId = encodeURIComponent(extractFormIdFromInput(formId));
    const question: Record<string, unknown> = {
      required: Boolean(payload.required),
    };

    if (payload.kind === 'multiple_choice') {
      const cleanedChoices = (payload.choices ?? [])
        .map((c) => c.trim())
        .filter(Boolean);
      question.choiceQuestion = {
        type: 'RADIO',
        options: (cleanedChoices.length > 0 ? cleanedChoices : ['Option 1', 'Option 2']).map(
          (value) => ({ value })
        ),
      };
    } else {
      question.textQuestion = {
        paragraph: payload.kind === 'paragraph',
      };
    }

    await workspaceFetch(
      `https://forms.googleapis.com/v1/forms/${safeFormId}:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              createItem: {
                item: {
                  title: payload.title.trim(),
                  questionItem: { question },
                },
                location: { index: payload.locationIndex ?? 0 },
              },
            },
          ],
        }),
      }
    );
  },
};

// ============================================================================
// Google Chat API (chat.googleapis.com/v1)
// ============================================================================

export interface WorkspaceChatSpace {
  name: string;
  type?: 'ROOM' | 'DM' | 'SPACE' | 'DIRECT_MESSAGE' | 'GROUP_CHAT' | string;
  spaceType?: string;
  displayName?: string;
  singleUserBotDm?: boolean;
  externalUserAllowed?: boolean;
  spaceThreadingState?: string;
}

export interface WorkspaceChatMessage {
  name: string;
  sender?: {
    name?: string;
    displayName?: string;
    type?: string;
  };
  createTime?: string;
  lastUpdateTime?: string;
  text?: string;
  formattedText?: string;
  thread?: {
    name?: string;
  };
}

export interface WorkspaceChatMember {
  name: string;
  role?: string;
  state?: string;
  member?: {
    name?: string;
    displayName?: string;
    type?: string;
  };
}

function encodeChatSpaceResource(spaceNameOrId: string): string {
  const cleaned = spaceNameOrId.trim().replace(/^\/+|\/+$/g, '');
  const spaceId = cleaned.startsWith('spaces/') ? cleaned.slice('spaces/'.length) : cleaned;
  return `spaces/${encodeURIComponent(spaceId)}`;
}

function encodeChatMessageResource(messageName: string): string {
  const cleaned = messageName.trim().replace(/^\/+|\/+$/g, '');
  const match = cleaned.match(/^spaces\/([^/]+)\/messages\/([^/]+)$/);
  if (!match) {
    throw new WorkspaceApiError('Invalid Google Chat message reference.', 400, false);
  }
  return `spaces/${encodeURIComponent(match[1])}/messages/${encodeURIComponent(match[2])}`;
}

export const chatWorkspaceApi = {
  listSpaces: async (): Promise<WorkspaceChatSpace[]> => {
    const data = await workspaceFetch<{ spaces?: WorkspaceChatSpace[] }>(
      'https://chat.googleapis.com/v1/spaces?pageSize=50'
    );
    return data.spaces ?? [];
  },

  createSpace: async (displayName: string): Promise<WorkspaceChatSpace> => {
    return workspaceFetch<WorkspaceChatSpace>(
      'https://chat.googleapis.com/v1/spaces',
      {
        method: 'POST',
        body: JSON.stringify({
          spaceType: 'SPACE',
          displayName: displayName.trim(),
        }),
      }
    );
  },

  listMessages: async (spaceName: string): Promise<WorkspaceChatMessage[]> => {
    const safeSpace = encodeChatSpaceResource(spaceName);
    const search = new URLSearchParams({
      pageSize: '40',
      orderBy: 'createTime desc',
    });
    const data = await workspaceFetch<{ messages?: WorkspaceChatMessage[] }>(
      `https://chat.googleapis.com/v1/${safeSpace}/messages?${search.toString()}`
    );
    return data.messages ?? [];
  },

  sendMessage: async (
    spaceName: string,
    text: string
  ): Promise<WorkspaceChatMessage> => {
    const safeSpace = encodeChatSpaceResource(spaceName);
    return workspaceFetch<WorkspaceChatMessage>(
      `https://chat.googleapis.com/v1/${safeSpace}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ text: text.trim() }),
      }
    );
  },

  updateMessage: async (
    messageName: string,
    text: string
  ): Promise<WorkspaceChatMessage> => {
    const safeMsg = encodeChatMessageResource(messageName);
    return workspaceFetch<WorkspaceChatMessage>(
      `https://chat.googleapis.com/v1/${safeMsg}?updateMask=text`,
      {
        method: 'PATCH',
        body: JSON.stringify({ text: text.trim() }),
      }
    );
  },

  deleteMessage: async (messageName: string): Promise<void> => {
    const safeMsg = encodeChatMessageResource(messageName);
    await workspaceFetch<void>(`https://chat.googleapis.com/v1/${safeMsg}`, {
      method: 'DELETE',
    });
  },

  listMembers: async (spaceName: string): Promise<WorkspaceChatMember[]> => {
    const safeSpace = encodeChatSpaceResource(spaceName);
    const data = await workspaceFetch<{ memberships?: WorkspaceChatMember[] }>(
      `https://chat.googleapis.com/v1/${safeSpace}/members?pageSize=50`
    );
    return data.memberships ?? [];
  },
};

