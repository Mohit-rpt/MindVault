import React, { useState, useEffect, useRef, useCallback } from 'react';
import type {
  ChatSessionDto,
  ChatMessageDto,
  ContextSourceItem,
  GroundingValidationResult,
} from '@mindvault/shared';
import { useAuth } from '../../context/AuthContext';
import { ConversationHeader } from './ConversationHeader';
import { ChatTimeline } from './ChatTimeline';
import { ChatComposer, type ChatSendOptions } from './ChatComposer';
import { SourcePanel } from './SourcePanel';
import { AlertCircle } from 'lucide-react';
import { consumeSSEStream } from '../../lib/sse';

export interface KnowledgeAssistantProps {
  workspaceId: string;
  sessions?: ChatSessionDto[];
  activeSessionId?: string | null;
  onSelectSession?: (sessionId: string) => void;
  onNewSession?: () => void;
  onRenameSession?: (sessionId: string, newTitle: string) => Promise<void>;
  onArchiveSession?: (sessionId: string) => Promise<void>;
  onDeleteSession?: (sessionId: string) => Promise<void>;
  loadSessions?: () => Promise<void>;
  onToggleSidebar?: () => void;
}

export const KnowledgeAssistant: React.FC<KnowledgeAssistantProps> = ({
  workspaceId,
  sessions = [],
  activeSessionId = null,
  onSelectSession = () => {},
  onNewSession = () => {},
  onRenameSession = async () => {},
  onArchiveSession = async () => {},
  onDeleteSession = async () => {},
  loadSessions = async () => {},
  onToggleSidebar,
}) => {
  const { accessToken } = useAuth();

  const [messages, setMessages] = useState<ChatMessageDto[]>([]);
  const [sources, setSources] = useState<ContextSourceItem[]>([]);
  const [highlightedCitationId, setHighlightedCitationId] = useState<string | null>(null);

  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingAssistantId, setStreamingAssistantId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [showSourcesPanel, setShowSourcesPanel] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState<string>('');

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeStreamIdRef = useRef<number>(0);
  const suppressNextLoadForSessionRef = useRef<string | null>(null);
  const lastSendOptionsRef = useRef<ChatSendOptions>({
    mode: 'hybrid',
    topK: 5,
    temperature: 0.2,
    provider: 'gemini',
  });

  // Load messages whenever activeSessionId changes
  const loadMessages = useCallback(
    async (sessionId: string) => {
      setIsLoadingMessages(true);
      setError(null);
      try {
        const response = await fetch(`/api/conversations/${sessionId}/messages?limit=100`, {
          headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            'X-Workspace-ID': workspaceId,
          },
        });

        if (response.ok) {
          const json = await response.json();
          const loadedMessages: ChatMessageDto[] = Array.isArray(json.data)
            ? json.data
            : json.data?.items || [];
          setMessages(loadedMessages);

          // Find sources from the latest assistant message if available
          const lastAssistant = [...loadedMessages]
            .reverse()
            .find((m) => m.role === 'ASSISTANT' && m.citations && m.citations.length > 0);
          if (lastAssistant && lastAssistant.citations) {
            setSources(lastAssistant.citations);
          } else {
            setSources([]);
          }
        } else {
          const errData = await response.json().catch(() => ({}));
          setError(errData.error?.message || 'Failed to load conversation history.');
        }
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Network error while loading conversation messages.';
        setError(msg);
      } finally {
        setIsLoadingMessages(false);
      }
    },
    [workspaceId, accessToken],
  );

  // Reload messages when activeSessionId changes externally and abort any stale stream
  useEffect(() => {
    if (activeSessionId && suppressNextLoadForSessionRef.current === activeSessionId) {
      suppressNextLoadForSessionRef.current = null;
      return;
    }

    // Cancel any in-flight stream from a previous session
    activeStreamIdRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsStreaming(false);
    setStreamingAssistantId(undefined);

    if (activeSessionId) {
      loadMessages(activeSessionId);
    } else {
      setMessages([]);
      setSources([]);
    }
  }, [activeSessionId, loadMessages]);

  // Abort in-flight stream on unmount
  useEffect(() => {
    return () => {
      activeStreamIdRef.current += 1;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  const handleCitationClick = (citationId: string) => {
    setShowSourcesPanel(true);
    setHighlightedCitationId(citationId);
    const elementId = `source-${citationId.replace(/[^a-zA-Z0-9]/g, '')}`;
    setTimeout(() => {
      const el = document.getElementById(elementId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 50);
  };

  const handleStop = () => {
    activeStreamIdRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsStreaming(false);

    // Update active streaming message status to CANCELLED in UI
    if (streamingAssistantId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === streamingAssistantId ? { ...m, status: 'CANCELLED' } : m)),
      );
      setStreamingAssistantId(undefined);
    }
  };

  // Main streaming conversation dispatcher
  const handleSend = async (userQuery: string, options: ChatSendOptions) => {
    if (isStreaming) return;

    setError(null);
    setHighlightedCitationId(null);
    lastSendOptionsRef.current = options;

    const streamId = ++activeStreamIdRef.current;
    const isStaleStream = () => activeStreamIdRef.current !== streamId;

    // 1. Optimistically append USER message and placeholder ASSISTANT message immediately on submit
    const tempUserMessageId = `temp-user-${Date.now()}`;
    const tempAssistantMessageId = `temp-asst-${Date.now()}`;
    const initialSessionId = activeSessionId || 'pending-session';

    const tempUserMessage: ChatMessageDto = {
      id: tempUserMessageId,
      sessionId: initialSessionId,
      workspaceId,
      role: 'USER',
      content: userQuery,
      status: 'COMPLETED',
      sequenceNumber: messages.length + 1,
      citations: [],
      metadata: options.image
        ? {
            image: {
              mimeType: options.image.mimeType,
              data: options.image.data,
              name: options.image.name,
            },
          }
        : {},
      tokenEstimate: 0,
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };

    const tempAssistantMessage: ChatMessageDto = {
      id: tempAssistantMessageId,
      sessionId: initialSessionId,
      workspaceId,
      role: 'ASSISTANT',
      content: '',
      status: 'STREAMING',
      sequenceNumber: messages.length + 2,
      citations: [],
      metadata: {
        provider: options.provider,
        stage: 'preparing',
        userQuery,
      },
      tokenEstimate: 0,
      createdAt: new Date().toISOString(),
      completedAt: null,
    };

    setMessages((prev) => [...prev, tempUserMessage, tempAssistantMessage]);
    setIsStreaming(true);
    setStreamingAssistantId(tempAssistantMessageId);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let currentSessionId = activeSessionId;
    let realAssistantId = tempAssistantMessageId;
    let realUserMessageId = tempUserMessageId;
    let terminalHandled = false;

    try {
      // 2. Create a session first if none is active (while optimistic UI is already visible)
      if (!currentSessionId) {
        const createRes = await fetch('/api/conversations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            'X-Workspace-ID': workspaceId,
          },
          body: JSON.stringify({
            title: userQuery.trim().slice(0, 50) || 'New Conversation',
          }),
          signal: controller.signal,
        });

        if (!createRes.ok) {
          const errData = await createRes.json().catch(() => ({}));
          throw new Error(errData.error?.message || 'Failed to create conversation session.');
        }

        const createdJson = await createRes.json();
        const newSession: ChatSessionDto = createdJson.data;
        currentSessionId = newSession.id;

        if (isStaleStream()) return;

        // Prevent useEffect(activeSessionId) from wiping optimistic messages via loadMessages()
        suppressNextLoadForSessionRef.current = currentSessionId;
        onSelectSession(currentSessionId);
        void loadSessions();
      }

      // 3. Initiate SSE connection with request correlation ID
      const clientRequestId = `mv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const response = await fetch(`/api/conversations/${currentSessionId}/messages/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Request-ID': clientRequestId,
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          'X-Workspace-ID': workspaceId,
        },
        body: JSON.stringify({
          content: userQuery,
          provider: options.provider,
          image: options.image,
          retrieval: {
            mode: options.mode,
            topK: options.topK,
          },
          generation: {
            temperature: options.temperature,
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error?.message || `Server returned HTTP ${response.status}`);
      }

      if (!response.body) {
        throw new Error('ReadableStream not supported by browser response.');
      }

      const updateAssistant = (updater: (m: ChatMessageDto) => ChatMessageDto) => {
        if (isStaleStream()) return;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === realAssistantId || m.id === tempAssistantMessageId ? updater(m) : m,
          ),
        );
      };

      const { receivedTerminalEvent } = await consumeSSEStream(response.body, {
        signal: controller.signal,
        inactivityTimeoutMs: 45_000,
        onEvent: (eventType, data) => {
          if (isStaleStream()) return;

          switch (eventType) {
            case 'start': {
              realAssistantId = data.assistantMessageId || data.messageId || realAssistantId;
              realUserMessageId = data.userMessageId || realUserMessageId;
              setStreamingAssistantId(realAssistantId);

              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id === tempUserMessageId) {
                    return { ...m, id: realUserMessageId, sessionId: currentSessionId! };
                  }
                  if (m.id === tempAssistantMessageId) {
                    return {
                      ...m,
                      id: realAssistantId,
                      sessionId: currentSessionId!,
                      metadata: { ...(m.metadata || {}), stage: 'searching' },
                    };
                  }
                  return m;
                }),
              );
              break;
            }

            case 'retrieval_complete': {
              updateAssistant((m) => ({
                ...m,
                metadata: { ...(m.metadata || {}), stage: 'generating' },
              }));
              break;
            }

            case 'sources': {
              const retrievedSources: ContextSourceItem[] = data.sources || [];
              setSources(retrievedSources);
              updateAssistant((m) => ({
                ...m,
                citations: retrievedSources,
                metadata: { ...(m.metadata || {}), stage: 'generating' },
              }));
              break;
            }

            case 'token': {
              const textChunk = data.text || '';
              if (!textChunk) break;
              updateAssistant((m) => ({
                ...m,
                content: m.content + textChunk,
              }));
              break;
            }

            case 'validation': {
              const grounding: GroundingValidationResult = data.grounding;
              updateAssistant((m) => ({
                ...m,
                metadata: {
                  ...(m.metadata || {}),
                  grounding,
                },
              }));
              break;
            }

            case 'done': {
              if (terminalHandled) break;
              terminalHandled = true;
              updateAssistant((m) => ({
                ...m,
                ...(data.message ? data.message : {}),
                status: 'COMPLETED',
                metadata: {
                  ...(m.metadata || {}),
                  ...(data.message?.metadata || {}),
                  stage: undefined,
                },
                citations: data.citations || data.message?.citations || m.citations,
                tokenEstimate:
                  data.totalTokens || data.message?.tokenEstimate || m.tokenEstimate,
                completedAt: new Date().toISOString(),
              }));
              void loadSessions();
              break;
            }

            case 'error': {
              if (terminalHandled) break;
              terminalHandled = true;
              setError(data.message || 'Generation error');
              updateAssistant((m) => ({
                ...m,
                status: 'FAILED',
                metadata: { ...(m.metadata || {}), stage: undefined },
              }));
              void loadSessions();
              break;
            }
          }
        },
      });

      // Safe fallback if stream closed without emitting 'done' or 'error'
      if (!isStaleStream() && !controller.signal.aborted && !terminalHandled && !receivedTerminalEvent) {
        terminalHandled = true;
        setError('Connection ended before response completed. Please retry or continue.');
        updateAssistant((m) => ({
          ...m,
          status: 'FAILED',
          metadata: { ...(m.metadata || {}), stage: undefined },
        }));
      }
    } catch (err: unknown) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (!isAbort && !isStaleStream() && !terminalHandled) {
        terminalHandled = true;
        const errorMsg =
          err instanceof Error ? err.message : 'Failed to generate answer from knowledge base.';
        setError(errorMsg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === realAssistantId || m.id === tempAssistantMessageId || m.status === 'STREAMING'
              ? { ...m, status: 'FAILED', metadata: { ...(m.metadata || {}), stage: undefined } }
              : m,
          ),
        );
      }
    } finally {
      if (!isStaleStream()) {
        setIsStreaming(false);
        setStreamingAssistantId(undefined);
        abortControllerRef.current = null;
      }
    }
  };

  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-theme-bg overflow-hidden relative">
      {/* Minimal Header */}
      <ConversationHeader
        session={activeSession}
        onRename={(newTitle) => activeSessionId && onRenameSession(activeSessionId, newTitle)}
        onArchive={() => activeSessionId && onArchiveSession(activeSessionId)}
        onDelete={() => activeSessionId && onDeleteSession(activeSessionId)}
        onToggleSidebar={onToggleSidebar}
        evidenceCount={sources.length}
        onToggleEvidence={() => setShowSourcesPanel(!showSourcesPanel)}
        isEvidenceOpen={showSourcesPanel}
      />

      {/* Global Error Banner */}
      {error && (
        <div className="mx-4 mt-3 max-w-3xl sm:mx-auto w-full p-3 rounded-xl border border-rose-500/20 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2 shadow-subtle">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={() => setError(null)}
            className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Messages Timeline (Centered, comfortable measure) */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {isLoadingMessages ? (
          <div
            className="flex-1 max-w-3xl w-full mx-auto px-4 py-6 space-y-5"
            aria-label="Loading conversation history"
          >
            <div className="flex justify-end">
              <div className="h-10 w-2/5 rounded-2xl bg-theme-surface-secondary/80 animate-pulse" />
            </div>
            <div className="space-y-2">
              <div className="h-4 w-28 rounded bg-theme-surface-secondary/70 animate-pulse" />
              <div className="h-20 w-4/5 rounded-2xl bg-theme-surface-secondary/60 animate-pulse" />
            </div>
            <div className="flex justify-end">
              <div className="h-10 w-1/3 rounded-2xl bg-theme-surface-secondary/80 animate-pulse" />
            </div>
          </div>
        ) : (
          <ChatTimeline
            messages={messages}
            isStreaming={isStreaming}
            streamingAssistantId={streamingAssistantId}
            onCitationClick={handleCitationClick}
            onRetry={(content) => handleSend(content, lastSendOptionsRef.current)}
            onSelectPrompt={(prompt) => {
              handleSend(prompt, {
                mode: 'hybrid',
                topK: 5,
                temperature: 0.2,
                provider: 'gemini',
              });
            }}
          />
        )}
      </div>

      {/* Floating Bottom Composer */}
      <div className="p-3 sm:pb-6 bg-gradient-to-t from-theme-bg via-theme-bg to-transparent">
        <ChatComposer
          onSend={handleSend}
          onStop={handleStop}
          isStreaming={isStreaming}
          draftPrompt={draftPrompt}
        />
      </div>

      {/* Slide-Over Evidence Drawer */}
      {showSourcesPanel && sources.length > 0 && (
        <div className="fixed inset-y-0 right-0 z-40 w-full sm:w-96 bg-theme-surface border-l border-theme-border shadow-modal p-4 animate-slideIn flex flex-col">
          <SourcePanel
            sources={sources}
            highlightedCitationId={highlightedCitationId}
            onCitationClick={handleCitationClick}
            onClose={() => setShowSourcesPanel(false)}
          />
        </div>
      )}
    </div>
  );
};
