import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ChatMessageDto } from '@mindvault/shared';
import { AIProcessingIndicator } from '../ui/AIProcessingIndicator';
import { ChatMessage } from '../assistant/ChatMessage';
import { ProcessingStatus } from '../documents/ProcessingStatus';
import Logo from '../Logo';
import { ChatTimeline } from '../assistant/ChatTimeline';

function makeAssistantMessage(overrides: Partial<ChatMessageDto> = {}): ChatMessageDto {
  return {
    id: 'msg-1',
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    role: 'ASSISTANT',
    content: '',
    status: 'STREAMING',
    sequenceNumber: 2,
    citations: [],
    metadata: {},
    tokenEstimate: 0,
    createdAt: '2026-12-03T04:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

describe('Chat Header Cleanup & AIProcessingIndicator', () => {
  it('renders AIProcessingIndicator with 16 rounded radial segments and no internal text', () => {
    const html = renderToStaticMarkup(
      React.createElement(AIProcessingIndicator, { size: 'md', label: 'Thinking' }),
    );

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Thinking"');
    expect(html).toContain('mv-ai-ring');
    expect(html.match(/class="mv-ai-segment"/g)?.length).toBe(16);
    expect(html).toContain('stroke-linecap="round"');
  });

  it('removes MindVault branding and Gemini model badge from ChatMessage header and shows AIProcessingIndicator only while awaiting tokens', () => {
    const waitingHtml = renderToStaticMarkup(
      React.createElement(ChatMessage, {
        message: makeAssistantMessage({ metadata: { stage: 'searching' } }),
        isStreaming: true,
      }),
    );

    expect(waitingHtml).not.toContain('Gemini 3.8 Flash');
    expect(waitingHtml).not.toContain('MindVault');
    expect(waitingHtml).toContain('mv-ai-ring');
    expect(waitingHtml).toContain('Searching your knowledge...');

    const streamingWithTextHtml = renderToStaticMarkup(
      React.createElement(ChatMessage, {
        message: makeAssistantMessage({ content: 'Partial streamed answer' }),
        isStreaming: true,
      }),
    );
    expect(streamingWithTextHtml).not.toContain('mv-ai-ring');
    expect(streamingWithTextHtml).toContain('Partial streamed answer');

    const completedHtml = renderToStaticMarkup(
      React.createElement(ChatMessage, {
        message: makeAssistantMessage({
          content: 'Completed answer',
          status: 'COMPLETED',
        }),
        isStreaming: false,
      }),
    );
    expect(completedHtml).not.toContain('mv-ai-ring');
    expect(completedHtml).not.toContain('Gemini 3.8 Flash');

    const failedHtml = renderToStaticMarkup(
      React.createElement(ChatMessage, {
        message: makeAssistantMessage({
          content: 'Upstream error',
          status: 'FAILED',
        }),
        isStreaming: false,
      }),
    );
    expect(failedHtml).not.toContain('mv-ai-ring');
    expect(failedHtml).toContain('Generation failed.');
  });

  it('shows AIProcessingIndicator in ProcessingStatus only during PROCESSING and stops on COMPLETED or FAILED', () => {
    const processingHtml = renderToStaticMarkup(
      React.createElement(ProcessingStatus, {
        status: 'PROCESSING',
        stage: 'Embedding chunks',
      }),
    );
    expect(processingHtml).toContain('mv-ai-ring');
    expect(processingHtml).toContain('Embedding chunks');

    const completedHtml = renderToStaticMarkup(
      React.createElement(ProcessingStatus, { status: 'COMPLETED' }),
    );
    expect(completedHtml).not.toContain('mv-ai-ring');
    expect(completedHtml).toContain('Ready');

    const failedHtml = renderToStaticMarkup(
      React.createElement(ProcessingStatus, {
        status: 'FAILED',
        errorMessage: 'Worker failed',
      }),
    );
    expect(failedHtml).not.toContain('mv-ai-ring');
    expect(failedHtml).toContain('Failed');
  });

  it('renders landing-page circular black brain Logo at 32px with cream brain icon', () => {
    const html = renderToStaticMarkup(React.createElement(Logo, { size: 32 }));
    expect(html).toContain('rounded-full bg-ink');
    expect(html).toContain('width:32px;height:32px');
    expect(html).toContain('lucide-brain');
    expect(html).toContain('text-cream');
  });

  it('renders ChatTimeline empty state with heading and subtitle without sparkle icon', () => {
    const html = renderToStaticMarkup(React.createElement(ChatTimeline, { messages: [] }));
    expect(html).toContain('Your knowledge, connected.');
    expect(html).toContain(
      'Ask questions, explore ideas, and discover insights grounded in your uploaded documents.',
    );
    expect(html).not.toContain('lucide-sparkles');
  });
});
