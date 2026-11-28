import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Plus, Send, Sparkles, Wrench } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, relativeTime } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, ErrorState, Skeleton, Textarea, useToast } from '@/components/ui';

type Conversation = { id: string; title: string; updatedAt: string; messages: number };
type Message = { id: string; role: string; content: string; toolCalls: { tool: string; status: string }[]; createdAt: string };
type Detail = { id: string; title: string; messages: Message[]; runs: { id: string; model: string; status: string; latencyMs: number | null; tools: { id: string; tool: string; status: string; at: string }[] }[] };

const PROMPTS = [
  'Show my highest-scoring leads',
  'Explain why my best lead scores what it scores',
  'Summarise campaign performance',
  'Find 25 dental clinics in Pune with no website',
];

export default function AssistantPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const bottom = useRef<HTMLDivElement | null>(null);

  const conversations = useQuery({
    queryKey: ['assistant-conversations'],
    queryFn: () => api<{ conversations: Conversation[]; aiConfigured: boolean }>('/assistant/conversations'),
  });

  const active = activeId ?? conversations.data?.conversations[0]?.id ?? null;

  const detail = useQuery({
    queryKey: ['assistant-conversation', active],
    queryFn: () => api<Detail>(`/assistant/conversations/${active}`),
    enabled: !!active,
  });

  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/assistant/conversations', { method: 'POST' }),
    onSuccess: (data) => {
      setActiveId(data.id);
      void queryClient.invalidateQueries({ queryKey: ['assistant-conversations'] });
    },
  });

  const send = useMutation({
    mutationFn: (text: string) => api<{ reply: string; provider: string; tools: { tool: string; status: string }[] }>(`/assistant/conversations/${active}/messages`, { method: 'POST', body: { message: text } }),
    onSuccess: () => {
      setMessage('');
      void queryClient.invalidateQueries({ queryKey: ['assistant-conversation', active] });
      void queryClient.invalidateQueries({ queryKey: ['assistant-conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['session'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'The assistant could not answer', description: error.message }),
  });

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth' });
  }, [detail.data?.messages.length, send.isPending]);

  const startConversation = async () => {
    const existing = conversations.data?.conversations[0]?.id;
    if (existing) {
      setActiveId(existing);
      return;
    }
    create.mutate();
  };

  const submit = (text: string) => {
    if (!active) {
      create.mutate(undefined, { onSuccess: (data) => send.mutate(text) });
      return;
    }
    send.mutate(text);
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-ink-900">Assistant</h1>
          <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-ink-500">
            Works with your workspace data through audited tools — it can look things up, analyse websites, save leads and draft outreach, with each operation's credit cost disclosed.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={conversations.data?.aiConfigured ? 'success' : 'warning'} dot>
            {conversations.data?.aiConfigured ? 'Gemini connected' : 'Deterministic mode'}
          </Badge>
          <Button variant="secondary" loading={create.isPending} onClick={() => create.mutate()}>
            <Plus className="h-4 w-4" /> New chat
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Card className="flex max-h-[640px] flex-col">
          <CardHeader title="Conversations" subtitle={`${conversations.data?.conversations.length ?? 0} saved`} />
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {conversations.isLoading ? (
              <div className="space-y-2 p-2">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-10" />)}</div>
            ) : conversations.data?.conversations.length === 0 ? (
              <p className="px-2 py-6 text-center text-[12px] text-ink-400">No conversations yet.</p>
            ) : (
              conversations.data?.conversations.map((conversation) => (
                <button
                  key={conversation.id}
                  onClick={() => setActiveId(conversation.id)}
                  className={cn(
                    'mb-1 block w-full rounded-lg px-2.5 py-2 text-left',
                    conversation.id === active ? 'bg-ink-900 text-white' : 'text-ink-700 hover:bg-ink-100',
                  )}
                >
                  <span className="block truncate text-[12.5px] font-medium">{conversation.title || 'Untitled'}</span>
                  <span className={cn('block text-[10.5px]', conversation.id === active ? 'text-white/60' : 'text-ink-400')}>
                    {conversation.messages} messages · {relativeTime(conversation.updatedAt)}
                  </span>
                </button>
              ))
            )}
          </div>
        </Card>

        <Card className="flex h-[640px] flex-col">
          <div className="flex items-center gap-2 border-b border-ink-100 px-4 py-2.5">
            <Bot className="h-4 w-4 text-accent-600" />
            <p className="text-[13px] font-medium text-ink-900">{detail.data?.title || 'New conversation'}</p>
            {detail.data?.runs[0] ? (
              <span className="ml-auto text-[11px] text-ink-400">
                {detail.data.runs[0].model} · {detail.data.runs[0].latencyMs ?? 0}ms
              </span>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {!active ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <span className="mb-3 rounded-full border border-ink-200 bg-ink-50 p-3 text-accent-700"><Sparkles className="h-5 w-5" /></span>
                <p className="text-[14px] font-medium text-ink-900">Ask about your pipeline</p>
                <p className="mt-1 max-w-sm text-[12.5px] text-ink-500">Start a conversation, then try one of these:</p>
                <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                  {PROMPTS.map((prompt) => (
                    <button key={prompt} onClick={() => (active ? submit(prompt) : startConversation())} className="rounded-full border border-ink-200 px-2.5 py-1 text-[11.5px] text-ink-600 hover:bg-ink-50">
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : detail.isLoading ? (
              <div className="space-y-3">{Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-16" />)}</div>
            ) : detail.error ? (
              <ErrorState message={(detail.error as Error).message} onRetry={() => detail.refetch()} />
            ) : detail.data && detail.data.messages.length === 0 ? (
              <div className="space-y-2">
                <p className="text-[12.5px] text-ink-500">No messages yet. Try:</p>
                {PROMPTS.map((prompt) => (
                  <button key={prompt} onClick={() => submit(prompt)} className="block w-full rounded-lg border border-ink-200 px-3 py-2 text-left text-[12.5px] text-ink-700 hover:bg-ink-50">
                    {prompt}
                  </button>
                ))}
              </div>
            ) : (
              detail.data?.messages.map((entry) => (
                <div key={entry.id} className={cn('flex', entry.role === 'user' ? 'justify-end' : 'justify-start')}>
                  <div className={cn('max-w-[86%] rounded-xl px-3.5 py-2.5', entry.role === 'user' ? 'bg-ink-900 text-white' : 'border border-ink-200 bg-white')}>
                    <p className={cn('whitespace-pre-wrap text-[12.5px] leading-relaxed', entry.role === 'user' ? 'text-white' : 'text-ink-800')}>{entry.content}</p>
                    {entry.toolCalls.length > 0 ? (
                      <div className={cn('mt-2 flex flex-wrap gap-1 border-t pt-1.5', entry.role === 'user' ? 'border-white/20' : 'border-ink-100')}>
                        {entry.toolCalls.map((tool, index) => (
                          <span key={`${tool.tool}-${index}`} className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]', tool.status === 'SUCCEEDED' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800')}>
                            <Wrench className="h-2.5 w-2.5" /> {tool.tool.replace(/_/g, ' ')} · {tool.status.toLowerCase()}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              ))
            )}
            {send.isPending ? (
              <div className="flex justify-start">
                <div className="rounded-xl border border-ink-200 bg-white px-3.5 py-2.5 text-[12px] text-ink-500">Working through your workspace tools…</div>
              </div>
            ) : null}
            <div ref={bottom} />
          </div>

          <div className="border-t border-ink-100 p-3">
            <div className="flex items-end gap-2">
              <Textarea
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && message.trim().length > 1) {
                    event.preventDefault();
                    submit(message.trim());
                  }
                }}
                placeholder="Ask about leads, campaigns or what to do next…"
                className="min-h-[52px] text-[12.5px]"
              />
              <Button loading={send.isPending} disabled={message.trim().length < 2} onClick={() => submit(message.trim())}>
                <Send className="h-4 w-4" /> Send
              </Button>
            </div>
            <p className="mt-1.5 text-[11px] text-ink-400">Every tool action is recorded with its status. AI operations cost 1 credit when a model is used.</p>
          </div>
        </Card>
      </div>
    </div>
  );
}
