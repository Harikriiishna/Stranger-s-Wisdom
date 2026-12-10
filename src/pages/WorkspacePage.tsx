import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  CheckSquare,
  Circle,
  ExternalLink,
  FileSpreadsheet,
  FolderPlus,
  ListTodo,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Users,
} from 'lucide-react';
import firebaseConfig from '../../firebase-applet-config.json';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { Layout } from '../components/Layout';
import { EmptyState, ErrorState, LoadingSkeleton } from '../components/StateViews';
import {
  WorkspaceConfirmModal,
  type WorkspaceConfirmRequest,
} from '../components/WorkspaceConfirmModal';
import {
  auth,
  clearWorkspaceAccessToken,
  getWorkspaceAccessToken,
  initWorkspaceAuth,
  workspaceGoogleSignIn,
} from '../lib/firebase';
import {
  calendarWorkspaceApi,
  chatWorkspaceApi,
  extractFormIdFromInput,
  formsWorkspaceApi,
  tasksWorkspaceApi,
  WorkspaceApiError,
  type DriveFormSummary,
  type WorkspaceCalendar,
  type WorkspaceCalendarEvent,
  type WorkspaceChatMember,
  type WorkspaceChatMessage,
  type WorkspaceChatSpace,
  type WorkspaceForm,
  type WorkspaceFormItem,
  type WorkspaceFormResponse,
  type WorkspaceTask,
  type WorkspaceTaskList,
} from '../lib/workspaceApi';

type WorkspaceTab = 'calendar' | 'tasks' | 'forms' | 'chat';

const CHAT_CONSOLE_CONFIG_URL = `https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat?project=${encodeURIComponent(
  firebaseConfig.projectId
)}`;

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getDefaultEventWindow(): { start: string; end: string } {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  return {
    start: toLocalDateTimeInput(start),
    end: toLocalDateTimeInput(end),
  };
}

function formatEventTimeRange(event: WorkspaceCalendarEvent): string {
  if (event.start?.date && !event.start?.dateTime) {
    return `${event.start.date} · All day`;
  }
  const startRaw = event.start?.dateTime;
  const endRaw = event.end?.dateTime;
  if (!startRaw) return 'Unscheduled';

  const startDate = new Date(startRaw);
  const dateLabel = startDate.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const startTime = startDate.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (!endRaw) return `${dateLabel} · ${startTime}`;
  const endDate = new Date(endRaw);
  const endTime = endDate.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${dateLabel} · ${startTime}–${endTime}`;
}

function formatIsoDateShort(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatIsoDateTimeShort(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function describeFormQuestionType(item: WorkspaceFormItem): string {
  const q = item.questionItem?.question;
  if (!q) return 'Section';
  if (q.textQuestion) {
    return q.textQuestion.paragraph ? 'Paragraph' : 'Short text';
  }
  if (q.choiceQuestion) {
    if (q.choiceQuestion.type === 'CHECKBOX') return 'Checkboxes';
    if (q.choiceQuestion.type === 'DROP_DOWN') return 'Dropdown';
    return 'Multiple choice';
  }
  if (q.scaleQuestion) return 'Linear scale';
  return 'Question';
}

export function WorkspacePage({
  defaultTab = 'calendar',
}: {
  defaultTab?: WorkspaceTab;
}) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(defaultTab);
  const [needsAuth, setNeedsAuth] = useState<boolean>(() => !getWorkspaceAccessToken());
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [connectedEmail, setConnectedEmail] = useState<string | null>(
    () => auth.currentUser?.email ?? null
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Shared confirmation modal state (mandatory for all mutations)
  const [confirmRequest, setConfirmRequest] = useState<WorkspaceConfirmRequest | null>(
    null
  );
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  // Keep activeTab aligned with route if user navigates between subroutes
  useEffect(() => {
    setActiveTab(defaultTab);
  }, [defaultTab]);

  // Monitor auth state & in-memory Workspace token
  useEffect(() => {
    const unsub = initWorkspaceAuth(
      (user) => {
        setConnectedEmail(user.email ?? null);
        setNeedsAuth(!getWorkspaceAccessToken());
      },
      () => {
        setConnectedEmail(auth.currentUser?.email ?? null);
        setNeedsAuth(!getWorkspaceAccessToken());
      }
    );
    return () => unsub();
  }, []);

  const handleWorkspaceError = useCallback((err: unknown, fallback: string): string => {
    if (err instanceof WorkspaceApiError) {
      if (err.requiresReauth) {
        setNeedsAuth(true);
        setAuthError(err.message);
      }
      return err.message;
    }
    return err instanceof Error ? err.message : fallback;
  }, []);

  const handleSignIn = async (forceConsent = false) => {
    setAuthBusy(true);
    setAuthError(null);
    setStatusNotice(null);
    try {
      const { user } = await workspaceGoogleSignIn(forceConsent);
      setConnectedEmail(user.email ?? null);
      setNeedsAuth(false);
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or could not be completed.'
      );
      setNeedsAuth(true);
    } finally {
      setAuthBusy(false);
    }
  };

  const openConfirm = useCallback((req: WorkspaceConfirmRequest) => {
    setConfirmError(null);
    setConfirmRequest({
      ...req,
      onConfirm: async () => {
        setConfirmBusy(true);
        setConfirmError(null);
        try {
          await req.onConfirm();
          setConfirmRequest(null);
        } catch (err) {
          const msg = handleWorkspaceError(err, 'Could not complete that action.');
          setConfirmError(msg);
          if (err instanceof WorkspaceApiError && err.requiresReauth) {
            setConfirmRequest(null);
          }
        } finally {
          setConfirmBusy(false);
        }
      },
    });
  }, [handleWorkspaceError]);

  // ============================================================================
  // Calendar State & Handlers
  // ============================================================================
  const [calendars, setCalendars] = useState<WorkspaceCalendar[]>([]);
  const [selectedCalendarId, setSelectedCalendarId] = useState<string>('primary');
  const [calendarRangeDays, setCalendarRangeDays] = useState<7 | 30 | 90>(30);
  const [calendarFilter, setCalendarFilter] = useState('');
  const [events, setEvents] = useState<WorkspaceCalendarEvent[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  const [showEventComposer, setShowEventComposer] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [eventTitle, setEventTitle] = useState('');
  const [eventStart, setEventStart] = useState(() => getDefaultEventWindow().start);
  const [eventEnd, setEventEnd] = useState(() => getDefaultEventWindow().end);
  const [eventLocation, setEventLocation] = useState('');
  const [eventDescription, setEventDescription] = useState('');
  const [eventFormError, setEventFormError] = useState<string | null>(null);

  const loadCalendarData = useCallback(
    async (calIdOverride?: string) => {
      if (!getWorkspaceAccessToken()) {
        setNeedsAuth(true);
        return;
      }
      setCalendarLoading(true);
      setCalendarError(null);
      try {
        const calList = await calendarWorkspaceApi.listCalendars();
        setCalendars(calList);
        const targetId =
          calIdOverride ??
          (calList.some((c) => c.id === selectedCalendarId)
            ? selectedCalendarId
            : calList.find((c) => c.primary)?.id ?? calList[0]?.id ?? 'primary');
        setSelectedCalendarId(targetId);

        const now = new Date();
        const max = new Date(now.getTime() + calendarRangeDays * 24 * 60 * 60 * 1000);
        const eventItems = await calendarWorkspaceApi.listEvents({
          calendarId: targetId,
          timeMin: now.toISOString(),
          timeMax: max.toISOString(),
          maxResults: 50,
        });
        setEvents(eventItems);
      } catch (err) {
        setCalendarError(
          handleWorkspaceError(err, 'Unable to load Google Calendar events.')
        );
      } finally {
        setCalendarLoading(false);
      }
    },
    [calendarRangeDays, handleWorkspaceError, selectedCalendarId]
  );

  const filteredEvents = useMemo(() => {
    const q = calendarFilter.trim().toLowerCase();
    if (!q) return events;
    return events.filter(
      (ev) =>
        (ev.summary ?? '').toLowerCase().includes(q) ||
        (ev.location ?? '').toLowerCase().includes(q) ||
        (ev.description ?? '').toLowerCase().includes(q)
    );
  }, [calendarFilter, events]);

  const resetEventComposer = () => {
    const win = getDefaultEventWindow();
    setEditingEventId(null);
    setEventTitle('');
    setEventStart(win.start);
    setEventEnd(win.end);
    setEventLocation('');
    setEventDescription('');
    setEventFormError(null);
    setShowEventComposer(false);
  };

  const startEditEvent = (ev: WorkspaceCalendarEvent) => {
    setEditingEventId(ev.id);
    setEventTitle(ev.summary ?? '');
    if (ev.start?.dateTime) {
      setEventStart(toLocalDateTimeInput(new Date(ev.start.dateTime)));
    } else if (ev.start?.date) {
      setEventStart(`${ev.start.date}T09:00`);
    }
    if (ev.end?.dateTime) {
      setEventEnd(toLocalDateTimeInput(new Date(ev.end.dateTime)));
    } else if (ev.end?.date) {
      setEventEnd(`${ev.end.date}T10:00`);
    }
    setEventLocation(ev.location ?? '');
    setEventDescription(ev.description ?? '');
    setEventFormError(null);
    setShowEventComposer(true);
  };

  const handleSubmitEventForm = (e: React.FormEvent) => {
    e.preventDefault();
    setEventFormError(null);
    if (!eventTitle.trim()) {
      setEventFormError('Please enter an event title.');
      return;
    }
    const startDate = new Date(eventStart);
    const endDate = new Date(eventEnd);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      setEventFormError('Please provide valid start and end times.');
      return;
    }
    if (endDate <= startDate) {
      setEventFormError('End time must be after the start time.');
      return;
    }

    const calendarLabel =
      calendars.find((c) => c.id === selectedCalendarId)?.summary || 'Primary Calendar';

    if (editingEventId) {
      const targetEventId = editingEventId;
      openConfirm({
        title: 'Save calendar event changes?',
        description: 'This will update the event in your Google Calendar.',
        details: [
          `Calendar: ${calendarLabel}`,
          `Title: ${eventTitle.trim()}`,
          `Starts: ${startDate.toLocaleString()}`,
          `Ends: ${endDate.toLocaleString()}`,
        ],
        confirmLabel: 'Save Event',
        onConfirm: async () => {
          await calendarWorkspaceApi.updateEvent(selectedCalendarId, targetEventId, {
            summary: eventTitle.trim(),
            location: eventLocation,
            description: eventDescription,
            startIso: startDate.toISOString(),
            endIso: endDate.toISOString(),
          });
          setStatusNotice(`Updated "${eventTitle.trim()}" in Google Calendar.`);
          resetEventComposer();
          await loadCalendarData(selectedCalendarId);
        },
      });
    } else {
      openConfirm({
        title: 'Create Google Calendar event?',
        description: 'Confirm adding this event to your Google Calendar.',
        details: [
          `Calendar: ${calendarLabel}`,
          `Title: ${eventTitle.trim()}`,
          `Starts: ${startDate.toLocaleString()}`,
          `Ends: ${endDate.toLocaleString()}`,
          ...(eventLocation.trim() ? [`Location: ${eventLocation.trim()}`] : []),
        ],
        confirmLabel: 'Create Event',
        onConfirm: async () => {
          await calendarWorkspaceApi.createEvent(selectedCalendarId, {
            summary: eventTitle.trim(),
            location: eventLocation,
            description: eventDescription,
            startIso: startDate.toISOString(),
            endIso: endDate.toISOString(),
          });
          setStatusNotice(`Created "${eventTitle.trim()}" in Google Calendar.`);
          resetEventComposer();
          await loadCalendarData(selectedCalendarId);
        },
      });
    }
  };

  // ============================================================================
  // Tasks State & Handlers
  // ============================================================================
  const [taskLists, setTaskLists] = useState<WorkspaceTaskList[]>([]);
  const [selectedTaskListId, setSelectedTaskListId] = useState<string>('');
  const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
  const [showCompletedTasks, setShowCompletedTasks] = useState(true);
  const [taskFilter, setTaskFilter] = useState('');
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);

  const [showNewListForm, setShowNewListForm] = useState(false);
  const [newListTitle, setNewListTitle] = useState('');

  const [showTaskComposer, setShowTaskComposer] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDueDate, setTaskDueDate] = useState('');
  const [taskNotes, setTaskNotes] = useState('');
  const [taskFormError, setTaskFormError] = useState<string | null>(null);

  const loadTasksData = useCallback(
    async (listIdOverride?: string) => {
      if (!getWorkspaceAccessToken()) {
        setNeedsAuth(true);
        return;
      }
      setTasksLoading(true);
      setTasksError(null);
      try {
        const lists = await tasksWorkspaceApi.listTaskLists();
        setTaskLists(lists);
        const targetListId =
          listIdOverride ??
          (lists.some((l) => l.id === selectedTaskListId)
            ? selectedTaskListId
            : lists[0]?.id ?? '');
        setSelectedTaskListId(targetListId);
        if (targetListId) {
          const taskItems = await tasksWorkspaceApi.listTasks(
            targetListId,
            showCompletedTasks
          );
          setTasks(taskItems);
        } else {
          setTasks([]);
        }
      } catch (err) {
        setTasksError(handleWorkspaceError(err, 'Unable to load Google Tasks.'));
      } finally {
        setTasksLoading(false);
      }
    },
    [handleWorkspaceError, selectedTaskListId, showCompletedTasks]
  );

  const filteredTasks = useMemo(() => {
    const q = taskFilter.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.notes ?? '').toLowerCase().includes(q)
    );
  }, [taskFilter, tasks]);

  const resetTaskComposer = () => {
    setEditingTaskId(null);
    setTaskTitle('');
    setTaskDueDate('');
    setTaskNotes('');
    setTaskFormError(null);
    setShowTaskComposer(false);
  };

  const handleSubmitTaskForm = (e: React.FormEvent) => {
    e.preventDefault();
    setTaskFormError(null);
    if (!selectedTaskListId) {
      setTaskFormError('Select or create a task list first.');
      return;
    }
    if (!taskTitle.trim()) {
      setTaskFormError('Please enter a task title.');
      return;
    }
    const listTitle =
      taskLists.find((l) => l.id === selectedTaskListId)?.title || 'Task List';
    const dueIso = taskDueDate ? `${taskDueDate}T00:00:00.000Z` : undefined;

    if (editingTaskId) {
      const targetId = editingTaskId;
      openConfirm({
        title: 'Save task changes?',
        description: 'This updates the task in Google Tasks.',
        details: [
          `List: ${listTitle}`,
          `Title: ${taskTitle.trim()}`,
          `Due: ${taskDueDate || 'None'}`,
        ],
        confirmLabel: 'Save Task',
        onConfirm: async () => {
          await tasksWorkspaceApi.updateTask(selectedTaskListId, targetId, {
            title: taskTitle.trim(),
            notes: taskNotes,
            dueIso: taskDueDate ? `${taskDueDate}T00:00:00.000Z` : null,
          });
          setStatusNotice(`Updated task "${taskTitle.trim()}".`);
          resetTaskComposer();
          await loadTasksData(selectedTaskListId);
        },
      });
    } else {
      openConfirm({
        title: 'Create Google Task?',
        description: 'Confirm adding this task to your Google Tasks list.',
        details: [
          `List: ${listTitle}`,
          `Title: ${taskTitle.trim()}`,
          ...(taskDueDate ? [`Due: ${taskDueDate}`] : []),
        ],
        confirmLabel: 'Create Task',
        onConfirm: async () => {
          await tasksWorkspaceApi.createTask(selectedTaskListId, {
            title: taskTitle.trim(),
            notes: taskNotes,
            dueIso,
          });
          setStatusNotice(`Added "${taskTitle.trim()}" to ${listTitle}.`);
          resetTaskComposer();
          await loadTasksData(selectedTaskListId);
        },
      });
    }
  };

  // ============================================================================
  // Forms State & Handlers
  // ============================================================================
  const [driveForms, setDriveForms] = useState<DriveFormSummary[]>([]);
  const [formsListLoading, setFormsListLoading] = useState(false);
  const [formsListError, setFormsListError] = useState<string | null>(null);
  const [formLookupInput, setFormLookupInput] = useState('');

  const [selectedFormId, setSelectedFormId] = useState<string | null>(null);
  const [selectedForm, setSelectedForm] = useState<WorkspaceForm | null>(null);
  const [formResponses, setFormResponses] = useState<WorkspaceFormResponse[]>([]);
  const [formDetailLoading, setFormDetailLoading] = useState(false);
  const [formDetailError, setFormDetailError] = useState<string | null>(null);
  const [formDetailTab, setFormDetailTab] = useState<'questions' | 'responses'>(
    'questions'
  );

  const [showNewFormModal, setShowNewFormModal] = useState(false);
  const [newFormTitle, setNewFormTitle] = useState('');
  const [newFormDocTitle, setNewFormDocTitle] = useState('');

  const [showAddQuestionForm, setShowAddQuestionForm] = useState(false);
  const [questionTitle, setQuestionTitle] = useState('');
  const [questionKind, setQuestionKind] = useState<
    'short_text' | 'paragraph' | 'multiple_choice'
  >('short_text');
  const [questionChoicesText, setQuestionChoicesText] = useState('Option 1\nOption 2');
  const [questionRequired, setQuestionRequired] = useState(false);

  const loadFormsIndex = useCallback(async () => {
    if (!getWorkspaceAccessToken()) {
      setNeedsAuth(true);
      return;
    }
    setFormsListLoading(true);
    setFormsListError(null);
    try {
      const files = await formsWorkspaceApi.listUserForms();
      setDriveForms(files);
    } catch (err) {
      setFormsListError(handleWorkspaceError(err, 'Unable to load your Google Forms.'));
    } finally {
      setFormsListLoading(false);
    }
  }, [handleWorkspaceError]);

  const loadFormDetails = useCallback(
    async (rawFormId: string) => {
      const cleanId = extractFormIdFromInput(rawFormId);
      if (!cleanId) return;
      if (!getWorkspaceAccessToken()) {
        setNeedsAuth(true);
        return;
      }
      setSelectedFormId(cleanId);
      setFormDetailLoading(true);
      setFormDetailError(null);
      try {
        const [formData, responsesData] = await Promise.all([
          formsWorkspaceApi.getForm(cleanId),
          formsWorkspaceApi.listResponses(cleanId).catch(() => [] as WorkspaceFormResponse[]),
        ]);
        setSelectedForm(formData);
        setFormResponses(responsesData);
      } catch (err) {
        setFormDetailError(
          handleWorkspaceError(err, 'Unable to load that Google Form.')
        );
      } finally {
        setFormDetailLoading(false);
      }
    },
    [handleWorkspaceError]
  );

  // Question ID -> Title lookup map for rendering response answers cleanly
  const questionTitleById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of selectedForm?.items ?? []) {
      const qId = item.questionItem?.question?.questionId;
      if (qId) {
        map[qId] = item.title || 'Untitled question';
      }
    }
    return map;
  }, [selectedForm]);

  // ============================================================================
  // Google Chat State & Handlers
  // ============================================================================
  const [chatSpaces, setChatSpaces] = useState<WorkspaceChatSpace[]>([]);
  const [selectedSpaceName, setSelectedSpaceName] = useState<string | null>(null);
  const [chatSpacesLoading, setChatSpacesLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatErrorStatus, setChatErrorStatus] = useState<number | null>(null);

  const [chatMessages, setChatMessages] = useState<WorkspaceChatMessage[]>([]);
  const [chatMembers, setChatMembers] = useState<WorkspaceChatMember[]>([]);
  const [chatDetailLoading, setChatDetailLoading] = useState(false);
  const [showChatMembers, setShowChatMembers] = useState(false);

  const [showNewSpaceForm, setShowNewSpaceForm] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [chatDraftText, setChatDraftText] = useState('');
  const [editingMessageName, setEditingMessageName] = useState<string | null>(null);
  const [editingMessageText, setEditingMessageText] = useState('');

  const loadChatSpaceDetail = useCallback(
    async (spaceName: string) => {
      if (!getWorkspaceAccessToken()) {
        setNeedsAuth(true);
        return;
      }
      setSelectedSpaceName(spaceName);
      setChatDetailLoading(true);
      setChatError(null);
      setChatErrorStatus(null);
      try {
        const [msgs, members] = await Promise.all([
          chatWorkspaceApi.listMessages(spaceName),
          chatWorkspaceApi.listMembers(spaceName).catch(() => [] as WorkspaceChatMember[]),
        ]);
        setChatMessages([...msgs].reverse());
        setChatMembers(members);
      } catch (err) {
        if (err instanceof WorkspaceApiError) {
          setChatErrorStatus(err.status);
        }
        setChatError(handleWorkspaceError(err, 'Unable to load Google Chat messages.'));
      } finally {
        setChatDetailLoading(false);
      }
    },
    [handleWorkspaceError]
  );

  const loadChatSpaces = useCallback(
    async (spaceOverride?: string) => {
      if (!getWorkspaceAccessToken()) {
        setNeedsAuth(true);
        return;
      }
      setChatSpacesLoading(true);
      setChatError(null);
      setChatErrorStatus(null);
      try {
        const spaces = await chatWorkspaceApi.listSpaces();
        setChatSpaces(spaces);
        const target =
          spaceOverride ??
          (selectedSpaceName && spaces.some((s) => s.name === selectedSpaceName)
            ? selectedSpaceName
            : spaces[0]?.name ?? null);
        setSelectedSpaceName(target);
        if (target) {
          await loadChatSpaceDetail(target);
        } else {
          setChatMessages([]);
          setChatMembers([]);
        }
      } catch (err) {
        if (err instanceof WorkspaceApiError) {
          setChatErrorStatus(err.status);
        }
        setChatError(handleWorkspaceError(err, 'Unable to load Google Chat spaces.'));
      } finally {
        setChatSpacesLoading(false);
      }
    },
    [handleWorkspaceError, loadChatSpaceDetail, selectedSpaceName]
  );

  // Trigger initial fetch when switching tabs and authenticated
  useEffect(() => {
    if (needsAuth) return;
    if (activeTab === 'calendar') {
      void loadCalendarData();
    } else if (activeTab === 'tasks') {
      void loadTasksData();
    } else if (activeTab === 'forms') {
      void loadFormsIndex();
    } else if (activeTab === 'chat') {
      void loadChatSpaces();
    }
  }, [
    activeTab,
    needsAuth,
    loadCalendarData,
    loadTasksData,
    loadFormsIndex,
    loadChatSpaces,
  ]);

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-white">
              Google Workspace
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Manage your Google Calendar schedule, Google Tasks checklists, Google Forms, and Google Chat spaces in one place.
            </p>
          </div>
          {!needsAuth && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              {connectedEmail && (
                <span className="truncate max-w-[220px]">{connectedEmail}</span>
              )}
              <button
                type="button"
                onClick={() => {
                  clearWorkspaceAccessToken();
                  setNeedsAuth(true);
                  setStatusNotice(null);
                }}
                className="min-h-[36px] rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-1.5 font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/50 cursor-pointer whitespace-nowrap shrink-0"
              >
                Disconnect session
              </button>
            </div>
          )}
        </div>

        {/* Status notice */}
        {statusNotice && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-2xl border border-teal-500/35 bg-teal-500/10 px-4 py-3 text-sm text-teal-800 dark:text-teal-200"
          >
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="text-xs font-medium hover:underline cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* OAuth Gate when token is absent or expired */}
        {needsAuth ? (
          <section className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-6 sm:p-8 space-y-6">
            <div className="space-y-2 max-w-2xl">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Connect your Google Workspace account
              </h2>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                Sign in with Google to grant temporary in-session access to Calendar, Tasks, Forms, and Chat. Every change you make asks for your explicit confirmation first.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs text-slate-600 dark:text-slate-300">
              <div className="rounded-2xl border border-slate-200/80 dark:border-indigo-950/70 bg-slate-50 dark:bg-[#070B19] p-4 space-y-1">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <Calendar className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
                  <span>Google Calendar</span>
                </div>
                <p>View upcoming events, create schedules, edit details, or remove events.</p>
              </div>
              <div className="rounded-2xl border border-slate-200/80 dark:border-indigo-950/70 bg-slate-50 dark:bg-[#070B19] p-4 space-y-1">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <CheckSquare className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
                  <span>Google Tasks</span>
                </div>
                <p>Organize task lists, check off completed items, and track due dates.</p>
              </div>
              <div className="rounded-2xl border border-slate-200/80 dark:border-indigo-950/70 bg-slate-50 dark:bg-[#070B19] p-4 space-y-1">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <FileSpreadsheet className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
                  <span>Google Forms</span>
                </div>
                <p>Browse your forms, create new forms, add questions, and review responses.</p>
              </div>
              <div className="rounded-2xl border border-slate-200/80 dark:border-indigo-950/70 bg-slate-50 dark:bg-[#070B19] p-4 space-y-1">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <MessageSquare className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
                  <span>Google Chat</span>
                </div>
                <p>Read spaces and messages, send updates, and collaborate with Workspace teams.</p>
              </div>
            </div>

            {authError && (
              <p className="text-sm text-rose-500" role="alert">
                {authError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <GoogleSignInButton
                onClick={() => void handleSignIn(false)}
                disabled={authBusy}
                label={authBusy ? 'Connecting...' : 'Sign in with Google'}
              />
              {authError && (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={() => void handleSignIn(true)}
                  className="min-h-[44px] rounded-xl border border-slate-300 dark:border-indigo-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-indigo-950/50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  Re-authorize permissions
                </button>
              )}
            </div>
          </section>
        ) : (
          <>
            {/* Workspace Tab Bar */}
            <div
              role="tablist"
              aria-label="Google Workspace tools"
              className="flex flex-wrap items-center gap-2 border-b border-slate-200/90 dark:border-indigo-950 pb-3"
            >
              {(
                [
                  { id: 'calendar' as const, label: 'Calendar', icon: Calendar },
                  { id: 'tasks' as const, label: 'Tasks', icon: ListTodo },
                  { id: 'forms' as const, label: 'Forms', icon: FileSpreadsheet },
                  { id: 'chat' as const, label: 'Chat', icon: MessageSquare },
                ]
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={`min-h-[42px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-cyan-600 dark:bg-cyan-500 text-white dark:text-slate-950 font-semibold'
                        : 'border border-slate-200 dark:border-indigo-900 bg-white dark:bg-[#0D1326] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* ================================================================ */}
            {/* CALENDAR TAB                                                     */}
            {/* ================================================================ */}
            {activeTab === 'calendar' && (
              <section className="space-y-5">
                <div className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                      <select
                        aria-label="Select Google Calendar"
                        value={selectedCalendarId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setSelectedCalendarId(nextId);
                          void loadCalendarData(nextId);
                        }}
                        className="min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                      >
                        {calendars.length === 0 ? (
                          <option value="primary">Primary Calendar</option>
                        ) : (
                          calendars.map((cal) => (
                            <option key={cal.id} value={cal.id}>
                              {cal.summary}
                              {cal.primary ? ' (Primary)' : ''}
                            </option>
                          ))
                        )}
                      </select>

                      <select
                        aria-label="Event date range"
                        value={calendarRangeDays}
                        onChange={(e) =>
                          setCalendarRangeDays(Number(e.target.value) as 7 | 30 | 90)
                        }
                        className="min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                      >
                        <option value={7}>Next 7 days</option>
                        <option value={30}>Next 30 days</option>
                        <option value={90}>Next 90 days</option>
                      </select>

                      <div className="relative flex-1 min-w-[180px]">
                        <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="search"
                          value={calendarFilter}
                          onChange={(e) => setCalendarFilter(e.target.value)}
                          placeholder="Filter events..."
                          className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] pl-9 pr-3 text-sm text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void loadCalendarData()}
                        disabled={calendarLoading}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${calendarLoading ? 'animate-spin' : ''}`}
                        />
                        <span>Refresh</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (showEventComposer && !editingEventId) {
                            resetEventComposer();
                          } else {
                            const win = getDefaultEventWindow();
                            setEditingEventId(null);
                            setEventTitle('');
                            setEventStart(win.start);
                            setEventEnd(win.end);
                            setEventLocation('');
                            setEventDescription('');
                            setEventFormError(null);
                            setShowEventComposer(true);
                          }
                        }}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 cursor-pointer whitespace-nowrap"
                      >
                        <CalendarPlus className="h-3.5 w-3.5" />
                        <span>New Event</span>
                      </button>
                    </div>
                  </div>

                  {/* Create / Edit Event Form */}
                  {showEventComposer && (
                    <form
                      onSubmit={handleSubmitEventForm}
                      className="border-t border-slate-200/80 dark:border-indigo-950/70 pt-4 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          {editingEventId ? 'Edit Event' : 'Create Calendar Event'}
                        </h3>
                        <button
                          type="button"
                          onClick={resetEventComposer}
                          className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Event Title
                          </label>
                          <input
                            type="text"
                            required
                            value={eventTitle}
                            onChange={(e) => setEventTitle(e.target.value)}
                            placeholder="Reflection check-in, Study block..."
                            className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Starts
                          </label>
                          <input
                            type="datetime-local"
                            required
                            value={eventStart}
                            onChange={(e) => setEventStart(e.target.value)}
                            className="font-tabular w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Ends
                          </label>
                          <input
                            type="datetime-local"
                            required
                            value={eventEnd}
                            onChange={(e) => setEventEnd(e.target.value)}
                            className="font-tabular w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Location (optional)
                          </label>
                          <input
                            type="text"
                            value={eventLocation}
                            onChange={(e) => setEventLocation(e.target.value)}
                            placeholder="Video call, library..."
                            className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Description (optional)
                          </label>
                          <input
                            type="text"
                            value={eventDescription}
                            onChange={(e) => setEventDescription(e.target.value)}
                            placeholder="Notes or agenda..."
                            className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                      </div>

                      {eventFormError && (
                        <p className="text-xs text-rose-500" role="alert">
                          {eventFormError}
                        </p>
                      )}

                      <div className="flex justify-end gap-2">
                        <button
                          type="submit"
                          className="min-h-[42px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 cursor-pointer whitespace-nowrap"
                        >
                          {editingEventId ? 'Review & Save Changes' : 'Review & Create Event'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {calendarLoading ? (
                  <LoadingSkeleton count={3} />
                ) : calendarError ? (
                  <ErrorState message={calendarError} onRetry={() => void loadCalendarData()} />
                ) : filteredEvents.length === 0 ? (
                  <EmptyState
                    title="No upcoming events found"
                    subtitle={`No scheduled events match your filter in the next ${calendarRangeDays} days.`}
                  />
                ) : (
                  <div className="divide-y divide-slate-200/80 dark:divide-indigo-950/70 rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] overflow-hidden">
                    {filteredEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                      >
                        <div className="space-y-1 min-w-0">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-white break-words">
                            {ev.summary || '(Untitled event)'}
                          </h3>
                          <p className="font-tabular text-xs text-cyan-700 dark:text-cyan-400">
                            {formatEventTimeRange(ev)}
                            {ev.location ? ` · ${ev.location}` : ''}
                          </p>
                          {ev.description && (
                            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400 whitespace-pre-line break-words pt-1">
                              {ev.description}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {ev.htmlLink && (
                            <a
                              href={ev.htmlLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Open ${ev.summary || 'event'} in Google Calendar`}
                              className="min-h-[38px] inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 whitespace-nowrap"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              <span>Open</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => startEditEvent(ev)}
                            className="min-h-[38px] inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer whitespace-nowrap"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'Delete calendar event?',
                                description:
                                  'This permanently deletes the event from your Google Calendar.',
                                details: [
                                  `Title: ${ev.summary || '(Untitled event)'}`,
                                  `When: ${formatEventTimeRange(ev)}`,
                                ],
                                confirmLabel: 'Delete Event',
                                tone: 'danger',
                                onConfirm: async () => {
                                  await calendarWorkspaceApi.deleteEvent(
                                    selectedCalendarId,
                                    ev.id
                                  );
                                  setStatusNotice(
                                    `Deleted "${ev.summary || 'event'}" from Google Calendar.`
                                  );
                                  await loadCalendarData(selectedCalendarId);
                                },
                              })
                            }
                            className="min-h-[38px] inline-flex items-center gap-1 rounded-xl border border-rose-500/30 px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* ================================================================ */}
            {/* TASKS TAB                                                        */}
            {/* ================================================================ */}
            {activeTab === 'tasks' && (
              <section className="space-y-5">
                <div className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                      <select
                        aria-label="Select Google Tasks list"
                        value={selectedTaskListId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setSelectedTaskListId(nextId);
                          void loadTasksData(nextId);
                        }}
                        className="min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                      >
                        {taskLists.length === 0 ? (
                          <option value="">No task lists</option>
                        ) : (
                          taskLists.map((list) => (
                            <option key={list.id} value={list.id}>
                              {list.title}
                            </option>
                          ))
                        )}
                      </select>

                      <button
                        type="button"
                        onClick={() => setShowNewListForm((v) => !v)}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer whitespace-nowrap"
                      >
                        <FolderPlus className="h-3.5 w-3.5" />
                        <span>New List</span>
                      </button>

                      <div className="relative flex-1 min-w-[180px]">
                        <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="search"
                          value={taskFilter}
                          onChange={(e) => setTaskFilter(e.target.value)}
                          placeholder="Filter tasks..."
                          className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] pl-9 pr-3 text-sm text-slate-900 dark:text-white"
                        />
                      </div>

                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={showCompletedTasks}
                          onChange={(e) => setShowCompletedTasks(e.target.checked)}
                          className="h-4 w-4 accent-cyan-500"
                        />
                        <span>Show completed</span>
                      </label>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void loadTasksData()}
                        disabled={tasksLoading}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${tasksLoading ? 'animate-spin' : ''}`}
                        />
                        <span>Refresh</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (showTaskComposer && !editingTaskId) {
                            resetTaskComposer();
                          } else {
                            setEditingTaskId(null);
                            setTaskTitle('');
                            setTaskDueDate('');
                            setTaskNotes('');
                            setTaskFormError(null);
                            setShowTaskComposer(true);
                          }
                        }}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>New Task</span>
                      </button>
                    </div>
                  </div>

                  {/* Create New Task List */}
                  {showNewListForm && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newListTitle.trim()) return;
                        const name = newListTitle.trim();
                        openConfirm({
                          title: 'Create Google Tasks list?',
                          description: 'This creates a new task list in your Google Tasks.',
                          details: [`List name: ${name}`],
                          confirmLabel: 'Create List',
                          onConfirm: async () => {
                            const created = await tasksWorkspaceApi.createTaskList(name);
                            setNewListTitle('');
                            setShowNewListForm(false);
                            setStatusNotice(`Created task list "${created.title}".`);
                            await loadTasksData(created.id);
                          },
                        });
                      }}
                      className="border-t border-slate-200/80 dark:border-indigo-950/70 pt-4 flex flex-wrap items-center gap-2.5"
                    >
                      <input
                        type="text"
                        required
                        value={newListTitle}
                        onChange={(e) => setNewListTitle(e.target.value)}
                        placeholder="New task list title..."
                        className="flex-1 min-w-[200px] min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                      />
                      <button
                        type="submit"
                        className="min-h-[42px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer whitespace-nowrap"
                      >
                        Review & Create List
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowNewListForm(false)}
                        className="min-h-[42px] rounded-xl px-3 py-2 text-xs text-slate-500 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </form>
                  )}

                  {/* Create / Edit Task */}
                  {showTaskComposer && (
                    <form
                      onSubmit={handleSubmitTaskForm}
                      className="border-t border-slate-200/80 dark:border-indigo-950/70 pt-4 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          {editingTaskId ? 'Edit Task' : 'Create Task'}
                        </h3>
                        <button
                          type="button"
                          onClick={resetTaskComposer}
                          className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Task Title
                          </label>
                          <input
                            type="text"
                            required
                            value={taskTitle}
                            onChange={(e) => setTaskTitle(e.target.value)}
                            placeholder="Follow up, reflect on..."
                            className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Due Date (optional)
                          </label>
                          <input
                            type="date"
                            value={taskDueDate}
                            onChange={(e) => setTaskDueDate(e.target.value)}
                            className="font-tabular w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Notes (optional)
                          </label>
                          <textarea
                            rows={2}
                            value={taskNotes}
                            onChange={(e) => setTaskNotes(e.target.value)}
                            placeholder="Context or checklist details..."
                            className="w-full rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] p-3 text-sm text-slate-900 dark:text-white"
                          />
                        </div>
                      </div>

                      {taskFormError && (
                        <p className="text-xs text-rose-500" role="alert">
                          {taskFormError}
                        </p>
                      )}

                      <div className="flex justify-end">
                        <button
                          type="submit"
                          className="min-h-[42px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 cursor-pointer whitespace-nowrap"
                        >
                          {editingTaskId ? 'Review & Save Task' : 'Review & Add Task'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {tasksLoading ? (
                  <LoadingSkeleton count={3} />
                ) : tasksError ? (
                  <ErrorState message={tasksError} onRetry={() => void loadTasksData()} />
                ) : filteredTasks.length === 0 ? (
                  <EmptyState
                    title="No tasks in this view"
                    subtitle="Add a new task or adjust your filter to see items from Google Tasks."
                  />
                ) : (
                  <div className="divide-y divide-slate-200/80 dark:divide-indigo-950/70 rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] overflow-hidden">
                    {filteredTasks.map((task) => {
                      const isDone = task.status === 'completed';
                      return (
                        <div
                          key={task.id}
                          className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <button
                              type="button"
                              aria-label={
                                isDone
                                  ? `Mark "${task.title}" incomplete`
                                  : `Mark "${task.title}" completed`
                              }
                              onClick={() =>
                                openConfirm({
                                  title: isDone
                                    ? 'Reopen this task?'
                                    : 'Mark task completed?',
                                  description: isDone
                                    ? 'This moves the task back to active in Google Tasks.'
                                    : 'This marks the task as completed in Google Tasks.',
                                  details: [`Task: ${task.title}`],
                                  confirmLabel: isDone ? 'Reopen Task' : 'Mark Completed',
                                  onConfirm: async () => {
                                    await tasksWorkspaceApi.updateTask(
                                      selectedTaskListId,
                                      task.id,
                                      {
                                        status: isDone ? 'needsAction' : 'completed',
                                      }
                                    );
                                    setStatusNotice(
                                      isDone
                                        ? `Reopened "${task.title}".`
                                        : `Completed "${task.title}".`
                                    );
                                    await loadTasksData(selectedTaskListId);
                                  },
                                })
                              }
                              className="mt-0.5 text-cyan-600 dark:text-cyan-400 hover:text-cyan-500 cursor-pointer shrink-0"
                            >
                              {isDone ? (
                                <CheckCircle2 className="h-5 w-5 text-teal-600 dark:text-teal-400" />
                              ) : (
                                <Circle className="h-5 w-5" />
                              )}
                            </button>

                            <div className="space-y-1 min-w-0">
                              <p
                                className={`text-sm font-medium break-words ${
                                  isDone
                                    ? 'line-through text-slate-400 dark:text-slate-500'
                                    : 'text-slate-900 dark:text-white'
                                }`}
                              >
                                {task.title}
                              </p>
                              <div className="font-tabular text-xs text-slate-500 dark:text-slate-400">
                                {isDone ? 'Completed' : 'Open'}
                                {task.due ? ` · Due ${formatIsoDateShort(task.due)}` : ''}
                              </div>
                              {task.notes && (
                                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400 whitespace-pre-line break-words">
                                  {task.notes}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTaskId(task.id);
                                setTaskTitle(task.title);
                                setTaskDueDate(task.due ? task.due.slice(0, 10) : '');
                                setTaskNotes(task.notes ?? '');
                                setTaskFormError(null);
                                setShowTaskComposer(true);
                              }}
                              className="min-h-[38px] inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer whitespace-nowrap"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openConfirm({
                                  title: 'Delete this task?',
                                  description:
                                    'This permanently removes the task from Google Tasks.',
                                  details: [`Task: ${task.title}`],
                                  confirmLabel: 'Delete Task',
                                  tone: 'danger',
                                  onConfirm: async () => {
                                    await tasksWorkspaceApi.deleteTask(
                                      selectedTaskListId,
                                      task.id
                                    );
                                    setStatusNotice(`Deleted task "${task.title}".`);
                                    await loadTasksData(selectedTaskListId);
                                  },
                                })
                              }
                              className="min-h-[38px] inline-flex items-center gap-1 rounded-xl border border-rose-500/30 px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer whitespace-nowrap"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* ================================================================ */}
            {/* FORMS TAB                                                        */}
            {/* ================================================================ */}
            {activeTab === 'forms' && (
              <section className="space-y-5">
                {/* Lookup & Create Bar */}
                <div className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!formLookupInput.trim()) return;
                        void loadFormDetails(formLookupInput);
                      }}
                      className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]"
                    >
                      <input
                        type="text"
                        value={formLookupInput}
                        onChange={(e) => setFormLookupInput(e.target.value)}
                        placeholder="Paste Google Form ID or link..."
                        className="flex-1 min-w-[200px] min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                      />
                      <button
                        type="submit"
                        className="min-h-[42px] rounded-xl border border-slate-200 dark:border-indigo-900 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer whitespace-nowrap"
                      >
                        Open Form
                      </button>
                    </form>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void loadFormsIndex()}
                        disabled={formsListLoading}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${formsListLoading ? 'animate-spin' : ''}`}
                        />
                        <span>Refresh</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowNewFormModal((v) => !v)}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>New Form</span>
                      </button>
                    </div>
                  </div>

                  {showNewFormModal && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newFormTitle.trim()) return;
                        const title = newFormTitle.trim();
                        const docTitle = newFormDocTitle.trim() || title;
                        openConfirm({
                          title: 'Create Google Form?',
                          description:
                            'This creates a new form in your Google Drive.',
                          details: [
                            `Form Title: ${title}`,
                            `Document Name: ${docTitle}`,
                          ],
                          confirmLabel: 'Create Form',
                          onConfirm: async () => {
                            const created = await formsWorkspaceApi.createForm({
                              title,
                              documentTitle: docTitle,
                            });
                            setNewFormTitle('');
                            setNewFormDocTitle('');
                            setShowNewFormModal(false);
                            setStatusNotice(`Created form "${title}".`);
                            await loadFormsIndex();
                            await loadFormDetails(created.formId);
                          },
                        });
                      }}
                      className="border-t border-slate-200/80 dark:border-indigo-950/70 pt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
                    >
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Form Title
                        </label>
                        <input
                          type="text"
                          required
                          value={newFormTitle}
                          onChange={(e) => setNewFormTitle(e.target.value)}
                          placeholder="Community reflection survey"
                          className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Drive File Name (optional)
                        </label>
                        <input
                          type="text"
                          value={newFormDocTitle}
                          onChange={(e) => setNewFormDocTitle(e.target.value)}
                          placeholder="Same as form title"
                          className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          className="min-h-[42px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer whitespace-nowrap"
                        >
                          Review & Create Form
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowNewFormModal(false)}
                          className="min-h-[42px] px-3 text-xs text-slate-500 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Split View: Forms List & Selected Form Inspector */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  {/* Left: User's Google Forms */}
                  <div className="lg:col-span-5 space-y-3">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white px-1">
                      Your Google Forms
                    </h2>
                    {formsListLoading ? (
                      <LoadingSkeleton count={3} />
                    ) : formsListError ? (
                      <ErrorState
                        message={formsListError}
                        onRetry={() => void loadFormsIndex()}
                      />
                    ) : driveForms.length === 0 ? (
                      <EmptyState
                        title="No Google Forms found"
                        subtitle="Create a new form above or paste a Google Form ID or URL to inspect it."
                      />
                    ) : (
                      <div className="divide-y divide-slate-200/80 dark:divide-indigo-950/70 rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] overflow-hidden">
                        {driveForms.map((f) => {
                          const isSelected = selectedFormId === f.id;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => void loadFormDetails(f.id)}
                              className={`w-full text-left p-4 transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-cyan-500/10 text-slate-900 dark:text-white'
                                  : 'hover:bg-slate-50 dark:hover:bg-indigo-950/40'
                              }`}
                            >
                              <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                {f.name}
                              </p>
                              <p className="font-tabular text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                                Modified {formatIsoDateShort(f.modifiedTime)}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Right: Selected Form Details, Questions & Responses */}
                  <div className="lg:col-span-7">
                    {!selectedFormId ? (
                      <div className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-8 text-center space-y-2">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white">
                          Select a form to inspect
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Choose a Google Form on the left, create a new one, or paste a Form ID above to edit questions and read responses.
                        </p>
                      </div>
                    ) : formDetailLoading ? (
                      <LoadingSkeleton count={2} />
                    ) : formDetailError ? (
                      <ErrorState
                        message={formDetailError}
                        onRetry={() => void loadFormDetails(selectedFormId)}
                      />
                    ) : selectedForm ? (
                      <div className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-5 sm:p-6 space-y-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <h3 className="text-lg font-semibold text-slate-900 dark:text-white break-words">
                              {selectedForm.info?.title || 'Untitled Form'}
                            </h3>
                            <p className="font-tabular text-xs text-slate-500 dark:text-slate-400 break-all">
                              ID: {selectedForm.formId}
                            </p>
                            {selectedForm.info?.description && (
                              <p className="text-xs text-slate-600 dark:text-slate-300 pt-1">
                                {selectedForm.info.description}
                              </p>
                            )}
                          </div>
                          {selectedForm.responderUri && (
                            <a
                              href={selectedForm.responderUri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 whitespace-nowrap shrink-0"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              <span>Open Live Form</span>
                            </a>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 dark:border-indigo-950/70 pb-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setFormDetailTab('questions')}
                              className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap ${
                                formDetailTab === 'questions'
                                  ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-indigo-950/50'
                              }`}
                            >
                              <span className="font-tabular">
                                Questions ({selectedForm.items?.length ?? 0})
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setFormDetailTab('responses')}
                              className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap ${
                                formDetailTab === 'responses'
                                  ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-indigo-950/50'
                              }`}
                            >
                              <span className="font-tabular">
                                Responses ({formResponses.length})
                              </span>
                            </button>
                          </div>

                          {formDetailTab === 'questions' && (
                            <button
                              type="button"
                              onClick={() => setShowAddQuestionForm((v) => !v)}
                              className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer whitespace-nowrap"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              <span>Add Question</span>
                            </button>
                          )}
                        </div>

                        {formDetailTab === 'questions' && showAddQuestionForm && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (!questionTitle.trim()) return;
                              const title = questionTitle.trim();
                              const choices = questionChoicesText
                                .split('\n')
                                .map((s) => s.trim())
                                .filter(Boolean);
                              const locationIndex = selectedForm.items?.length ?? 0;

                              openConfirm({
                                title: 'Add question to Google Form?',
                                description:
                                  'This appends a new question to the live Google Form.',
                                details: [
                                  `Form: ${selectedForm.info?.title || selectedForm.formId}`,
                                  `Question: ${title}`,
                                  `Type: ${
                                    questionKind === 'multiple_choice'
                                      ? `Multiple choice (${choices.join(', ')})`
                                      : questionKind === 'paragraph'
                                      ? 'Paragraph'
                                      : 'Short text'
                                  }`,
                                  `Required: ${questionRequired ? 'Yes' : 'No'}`,
                                ],
                                confirmLabel: 'Add Question',
                                onConfirm: async () => {
                                  await formsWorkspaceApi.addQuestionItem(
                                    selectedForm.formId,
                                    {
                                      title,
                                      kind: questionKind,
                                      required: questionRequired,
                                      choices,
                                      locationIndex,
                                    }
                                  );
                                  setQuestionTitle('');
                                  setQuestionRequired(false);
                                  setShowAddQuestionForm(false);
                                  setStatusNotice(`Added question "${title}" to form.`);
                                  await loadFormDetails(selectedForm.formId);
                                },
                              });
                            }}
                            className="rounded-2xl border border-slate-200 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] p-4 space-y-3"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div className="sm:col-span-2">
                                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                                  Question Prompt
                                </label>
                                <input
                                  type="text"
                                  required
                                  value={questionTitle}
                                  onChange={(e) => setQuestionTitle(e.target.value)}
                                  placeholder="What advice helped you most this week?"
                                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-white dark:bg-[#0D1326] px-3.5 text-sm text-slate-900 dark:text-white"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                                  Question Type
                                </label>
                                <select
                                  value={questionKind}
                                  onChange={(e) =>
                                    setQuestionKind(
                                      e.target.value as
                                        | 'short_text'
                                        | 'paragraph'
                                        | 'multiple_choice'
                                    )
                                  }
                                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-white dark:bg-[#0D1326] px-3 text-sm text-slate-900 dark:text-white"
                                >
                                  <option value="short_text">Short text</option>
                                  <option value="paragraph">Paragraph</option>
                                  <option value="multiple_choice">Multiple choice</option>
                                </select>
                              </div>
                              <div className="flex items-center pt-5">
                                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={questionRequired}
                                    onChange={(e) => setQuestionRequired(e.target.checked)}
                                    className="h-4 w-4 accent-cyan-500"
                                  />
                                  <span>Required question</span>
                                </label>
                              </div>
                              {questionKind === 'multiple_choice' && (
                                <div className="sm:col-span-2">
                                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                                    Options (one per line)
                                  </label>
                                  <textarea
                                    rows={3}
                                    value={questionChoicesText}
                                    onChange={(e) => setQuestionChoicesText(e.target.value)}
                                    className="w-full rounded-xl border border-slate-300 dark:border-indigo-900 bg-white dark:bg-[#0D1326] p-3 text-sm text-slate-900 dark:text-white"
                                  />
                                </div>
                              )}
                            </div>

                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setShowAddQuestionForm(false)}
                                className="min-h-[38px] px-3 text-xs text-slate-500 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                className="min-h-[38px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-1.5 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer whitespace-nowrap"
                              >
                                Review & Add Question
                              </button>
                            </div>
                          </form>
                        )}

                        {formDetailTab === 'questions' ? (
                          (selectedForm.items ?? []).length === 0 ? (
                            <p className="text-sm text-slate-500 dark:text-slate-400 py-4 text-center">
                              This form has no questions yet. Click &ldquo;Add Question&rdquo; to create one.
                            </p>
                          ) : (
                            <div className="divide-y divide-slate-200/70 dark:divide-indigo-950/60">
                              {(selectedForm.items ?? []).map((item, idx) => (
                                <div
                                  key={item.itemId || idx}
                                  className="py-3.5 space-y-1"
                                >
                                  <div className="flex items-start justify-between gap-3">
                                    <p className="text-sm font-medium text-slate-900 dark:text-white">
                                      <span className="font-tabular text-slate-400 mr-2">
                                        {idx + 1}.
                                      </span>
                                      {item.title || 'Untitled item'}
                                      {item.questionItem?.question?.required ? ' *' : ''}
                                    </p>
                                    <span className="text-xs text-slate-500 dark:text-slate-400 shrink-0">
                                      {describeFormQuestionType(item)}
                                    </span>
                                  </div>
                                  {item.questionItem?.question?.choiceQuestion?.options && (
                                    <p className="text-xs text-slate-500 dark:text-slate-400 pl-6">
                                      Options:{' '}
                                      {item.questionItem.question.choiceQuestion.options
                                        .map((o) => o.value)
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </p>
                                  )}
                                </div>
                              ))}
                            </div>
                          )
                        ) : formResponses.length === 0 ? (
                          <p className="text-sm text-slate-500 dark:text-slate-400 py-4 text-center">
                            No responses have been submitted to this form yet.
                          </p>
                        ) : (
                          <div className="divide-y divide-slate-200/70 dark:divide-indigo-950/60">
                            {formResponses.map((resp) => {
                              const answerEntries = Object.entries(resp.answers ?? {});
                              return (
                                <div key={resp.responseId} className="py-4 space-y-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                                    <span className="font-tabular">
                                      Submitted{' '}
                                      {formatIsoDateTimeShort(
                                        resp.lastSubmittedTime || resp.createTime
                                      )}
                                    </span>
                                    {resp.respondentEmail && (
                                      <span>{resp.respondentEmail}</span>
                                    )}
                                  </div>
                                  {answerEntries.length === 0 ? (
                                    <p className="text-xs text-slate-500">
                                      No answer values recorded.
                                    </p>
                                  ) : (
                                    <dl className="space-y-1.5 text-xs">
                                      {answerEntries.map(([qKey, ans]) => {
                                        const label =
                                          questionTitleById[ans.questionId || qKey] ||
                                          'Question';
                                        const values = (ans.textAnswers?.answers ?? [])
                                          .map((a) => a.value)
                                          .filter(Boolean)
                                          .join(', ');
                                        return (
                                          <div key={qKey} className="space-y-0.5">
                                            <dt className="font-medium text-slate-700 dark:text-slate-300">
                                              {label}
                                            </dt>
                                            <dd className="text-slate-600 dark:text-slate-400">
                                              {values || '—'}
                                            </dd>
                                          </div>
                                        );
                                      })}
                                    </dl>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>
              </section>
            )}

            {/* ================================================================ */}
            {/* CHAT TAB                                                         */}
            {/* ================================================================ */}
            {activeTab === 'chat' && (
              <section className="space-y-5">
                {/* Prerequisites Notice */}
                <div className="rounded-2xl border border-slate-200/90 dark:border-indigo-950 bg-white dark:bg-[#0D1326] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5 text-xs text-slate-600 dark:text-slate-300">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Google Chat requirements
                    </p>
                    <p>
                      Requires a Business or Enterprise Google Workspace account and a one-time Chat app setup in Google Cloud Console.
                    </p>
                  </div>
                  <a
                    href={CHAT_CONSOLE_CONFIG_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Configure Chat App</span>
                  </a>
                </div>

                {/* Controls Bar */}
                <div className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                      <select
                        aria-label="Select Google Chat space"
                        value={selectedSpaceName ?? ''}
                        onChange={(e) => {
                          const next = e.target.value;
                          if (next) void loadChatSpaceDetail(next);
                        }}
                        className="min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                      >
                        {chatSpaces.length === 0 ? (
                          <option value="">No spaces loaded</option>
                        ) : (
                          chatSpaces.map((sp) => (
                            <option key={sp.name} value={sp.name}>
                              {sp.displayName || sp.name}
                              {sp.spaceType ? ` (${sp.spaceType})` : ''}
                            </option>
                          ))
                        )}
                      </select>

                      {selectedSpaceName && (
                        <button
                          type="button"
                          onClick={() => setShowChatMembers((v) => !v)}
                          className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer whitespace-nowrap"
                        >
                          <Users className="h-3.5 w-3.5" />
                          <span className="font-tabular">
                            Members ({chatMembers.length})
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void loadChatSpaces()}
                        disabled={chatSpacesLoading || chatDetailLoading}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-indigo-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${
                            chatSpacesLoading || chatDetailLoading ? 'animate-spin' : ''
                          }`}
                        />
                        <span>Refresh</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowNewSpaceForm((v) => !v)}
                        className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>New Space</span>
                      </button>
                    </div>
                  </div>

                  {showNewSpaceForm && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newSpaceName.trim()) return;
                        const name = newSpaceName.trim();
                        openConfirm({
                          title: 'Create Google Chat space?',
                          description: 'This creates a new space in your Google Chat.',
                          details: [`Space Name: ${name}`],
                          confirmLabel: 'Create Space',
                          onConfirm: async () => {
                            const created = await chatWorkspaceApi.createSpace(name);
                            setNewSpaceName('');
                            setShowNewSpaceForm(false);
                            setStatusNotice(`Created Chat space "${name}".`);
                            await loadChatSpaces(created.name);
                          },
                        });
                      }}
                      className="border-t border-slate-200/80 dark:border-indigo-950/70 pt-4 flex flex-wrap items-center gap-2.5"
                    >
                      <input
                        type="text"
                        required
                        value={newSpaceName}
                        onChange={(e) => setNewSpaceName(e.target.value)}
                        placeholder="New Chat space display name..."
                        className="flex-1 min-w-[200px] min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3.5 text-sm text-slate-900 dark:text-white"
                      />
                      <button
                        type="submit"
                        className="min-h-[42px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer whitespace-nowrap"
                      >
                        Review & Create Space
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowNewSpaceForm(false)}
                        className="min-h-[42px] px-3 text-xs text-slate-500 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </form>
                  )}
                </div>

                {/* Chat Error / 404 Chat App Not Configured State */}
                {chatSpacesLoading ? (
                  <LoadingSkeleton count={3} />
                ) : chatError ? (
                  <div className="rounded-3xl border border-rose-500/35 bg-white dark:bg-[#0D1326] p-6 space-y-4">
                    <div className="flex items-start gap-3">
                      <AlertCircle className="h-5 w-5 text-rose-500 shrink-0 mt-0.5" />
                      <div className="space-y-1.5 min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          {chatErrorStatus === 404 ||
                          chatError.toLowerCase().includes('chat app not found')
                            ? 'Google Chat app configuration required'
                            : 'Google Chat request failed'}
                        </h3>
                        <p className="text-sm text-slate-600 dark:text-slate-300 break-words">
                          {chatError}
                        </p>
                        {(chatErrorStatus === 404 ||
                          chatError.toLowerCase().includes('chat app not found')) && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                            Open the Google Cloud Console Chat Configuration page to set your App name, Avatar URL, and Description, and ensure you are signed in with a Business or Enterprise Google Workspace account.
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <a
                        href={CHAT_CONSOLE_CONFIG_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 whitespace-nowrap"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>Open Google Chat Console Config</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => void loadChatSpaces()}
                        className="min-h-[40px] rounded-xl border border-slate-200 dark:border-indigo-900 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer whitespace-nowrap"
                      >
                        Retry
                      </button>
                    </div>
                  </div>
                ) : !selectedSpaceName ? (
                  <EmptyState
                    title="No Google Chat spaces available"
                    subtitle="Create a new space above or join a space in Google Chat to view and send messages."
                  />
                ) : (
                  <div className="space-y-4">
                    {showChatMembers && (
                      <div className="rounded-2xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-4 space-y-2">
                        <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                          Space Members ({chatMembers.length})
                        </h3>
                        {chatMembers.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            No membership details returned.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                            {chatMembers.map((m) => (
                              <span key={m.name}>
                                {m.member?.displayName || m.member?.name || m.name}
                                {m.role ? ` (${m.role.replace('ROLE_', '').toLowerCase()})` : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Message Feed */}
                    <div className="rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] overflow-hidden">
                      {chatDetailLoading ? (
                        <div className="p-6">
                          <LoadingSkeleton count={2} />
                        </div>
                      ) : chatMessages.length === 0 ? (
                        <div className="p-8 text-center space-y-1">
                          <p className="text-sm font-semibold text-slate-900 dark:text-white">
                            No messages yet
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Send the first message to this Google Chat space below.
                          </p>
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-200/80 dark:divide-indigo-950/70">
                          {chatMessages.map((msg) => {
                            const isEditing = editingMessageName === msg.name;
                            return (
                              <div
                                key={msg.name}
                                className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                              >
                                <div className="space-y-1 min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                                      {msg.sender?.displayName ||
                                        msg.sender?.name ||
                                        'Member'}
                                    </span>
                                    <span className="font-tabular">
                                      · {formatIsoDateTimeShort(msg.createTime)}
                                    </span>
                                  </div>

                                  {isEditing ? (
                                    <form
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        if (!editingMessageText.trim()) return;
                                        const nextText = editingMessageText.trim();
                                        const targetName = msg.name;
                                        openConfirm({
                                          title: 'Update Chat message?',
                                          description:
                                            'This edits your message inside Google Chat.',
                                          details: [`New text: ${nextText}`],
                                          confirmLabel: 'Save Message',
                                          onConfirm: async () => {
                                            await chatWorkspaceApi.updateMessage(
                                              targetName,
                                              nextText
                                            );
                                            setEditingMessageName(null);
                                            setEditingMessageText('');
                                            setStatusNotice('Updated Google Chat message.');
                                            if (selectedSpaceName) {
                                              await loadChatSpaceDetail(selectedSpaceName);
                                            }
                                          },
                                        });
                                      }}
                                      className="pt-1 flex flex-wrap items-center gap-2"
                                    >
                                      <input
                                        type="text"
                                        required
                                        value={editingMessageText}
                                        onChange={(e) =>
                                          setEditingMessageText(e.target.value)
                                        }
                                        className="flex-1 min-w-[200px] min-h-[38px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-slate-50 dark:bg-[#070B19] px-3 text-sm text-slate-900 dark:text-white"
                                      />
                                      <button
                                        type="submit"
                                        className="min-h-[38px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-3 py-1 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer"
                                      >
                                        Review & Save
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingMessageName(null);
                                          setEditingMessageText('');
                                        }}
                                        className="min-h-[38px] px-2 text-xs text-slate-500 cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                    </form>
                                  ) : (
                                    <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-line break-words">
                                      {msg.text || msg.formattedText || '(Attachment or card message)'}
                                    </p>
                                  )}
                                </div>

                                {!isEditing && (
                                  <div className="flex items-center gap-2 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingMessageName(msg.name);
                                        setEditingMessageText(msg.text || '');
                                      }}
                                      className="min-h-[36px] inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-indigo-900 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openConfirm({
                                          title: 'Delete Google Chat message?',
                                          description:
                                            'This permanently removes the message from Google Chat.',
                                          details: [
                                            `Message: ${
                                              (msg.text || '').slice(0, 120) || msg.name
                                            }`,
                                          ],
                                          confirmLabel: 'Delete Message',
                                          tone: 'danger',
                                          onConfirm: async () => {
                                            await chatWorkspaceApi.deleteMessage(
                                              msg.name
                                            );
                                            setStatusNotice('Deleted Google Chat message.');
                                            if (selectedSpaceName) {
                                              await loadChatSpaceDetail(selectedSpaceName);
                                            }
                                          },
                                        })
                                      }
                                      className="min-h-[36px] inline-flex items-center gap-1 rounded-xl border border-rose-500/30 px-2.5 py-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      <span>Delete</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Compose Message */}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!selectedSpaceName || !chatDraftText.trim()) return;
                          const targetSpace = selectedSpaceName;
                          const spaceLabel =
                            chatSpaces.find((s) => s.name === targetSpace)?.displayName ||
                            targetSpace;
                          const body = chatDraftText.trim();
                          openConfirm({
                            title: 'Send Google Chat message?',
                            description:
                              'Confirm sending this message on your behalf.',
                            details: [`Space: ${spaceLabel}`, `Message: ${body}`],
                            confirmLabel: 'Send Message',
                            onConfirm: async () => {
                              await chatWorkspaceApi.sendMessage(targetSpace, body);
                              setChatDraftText('');
                              setStatusNotice(`Sent message to ${spaceLabel}.`);
                              await loadChatSpaceDetail(targetSpace);
                            },
                          });
                        }}
                        className="border-t border-slate-200/80 dark:border-indigo-950/70 p-4 flex flex-wrap items-center gap-2.5 bg-slate-50/70 dark:bg-[#070B19]/60"
                      >
                        <input
                          type="text"
                          value={chatDraftText}
                          onChange={(e) => setChatDraftText(e.target.value)}
                          placeholder="Write a message to this space..."
                          className="flex-1 min-w-[200px] min-h-[42px] rounded-xl border border-slate-300 dark:border-indigo-900 bg-white dark:bg-[#0D1326] px-3.5 text-sm text-slate-900 dark:text-white"
                        />
                        <button
                          type="submit"
                          disabled={!chatDraftText.trim()}
                          className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>Review & Send</span>
                        </button>
                      </form>
                    </div>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>

      <WorkspaceConfirmModal
        request={confirmRequest}
        busy={confirmBusy}
        error={confirmError}
        onCancel={() => {
          if (!confirmBusy) {
            setConfirmError(null);
            setConfirmRequest(null);
          }
        }}
      />
    </Layout>
  );
}
