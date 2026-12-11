import React, { useState, useRef, useEffect } from 'react';
import {
  Bot,
  X,
  Send,
  Sparkles,
  Mic,
  MicOff,
  Terminal,
  Trash2,
  Minimize2,
  Maximize2,
} from 'lucide-react';
import { queryAiChatbot, AIChatQueryResponse } from '../api/client';
import { UserRole } from '../types';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  meta?: AIChatQueryResponse;
}

interface AIChatbotProps {
  userRole?: UserRole;
}

export const AIChatbot: React.FC<AIChatbotProps> = ({ userRole = 'RECEPTIONIST' }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Hi! Ask me anything about appointments, doctors, patients, or clinic stats — I will call the live API and fetch the results for you.',
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isOpen]);

  const quickPrompts =
    userRole === 'SUPER_ADMIN'
      ? [
          "Today's appointments",
          'Dashboard summary',
          'List active doctors',
          'Show all clinic tenants',
          'Show new enquiries',
        ]
      : [
          "Today's appointments",
          'Dashboard summary',
          'List active doctors',
          'Available slots today',
        ];

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || loading) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
    };

    const nextHistory = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    if (!textOverride) setInput('');
    setLoading(true);

    try {
      const res = await queryAiChatbot(text, nextHistory);
      const botMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        meta: res,
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: err?.response?.data?.detail || 'Sorry, I could not complete that API query.',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const toggleMic = () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return;

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onstart = () => setIsListening(true);
    rec.onresult = (e: any) => {
      const spoken = e.results?.[0]?.[0]?.transcript || '';
      if (spoken) {
        setInput(spoken);
        sendMessage(spoken);
      }
    };
    rec.onerror = () => setIsListening(false);
    rec.onend = () => setIsListening(false);
    recognitionRef.current = rec;
    rec.start();
  };

  const renderStructuredData = (data: any) => {
    if (!data) return null;

    if (Array.isArray(data)) {
      if (data.length === 0) return null;
      const cols = Object.keys(data[0]).filter((k) => k !== 'id').slice(0, 4);
      return (
        <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-[11px] text-left">
            <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
              <tr>
                {cols.map((c) => (
                  <th key={c} className="px-2 py-1 capitalize whitespace-nowrap">
                    {c.replace(/_/g, ' ')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.slice(0, 6).map((row, idx) => (
                <tr key={row.id || idx} className="hover:bg-slate-50">
                  {cols.map((c) => (
                    <td key={c} className="px-2 py-1 text-slate-700 max-w-[130px] truncate">
                      {typeof row[c] === 'boolean' ? (row[c] ? 'Yes' : 'No') : String(row[c] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {data.length > 6 && (
            <div className="px-2 py-1 text-[10px] text-slate-400 bg-slate-50 border-t border-slate-100">
              Showing 6 of {data.length} records
            </div>
          )}
        </div>
      );
    }

    if (typeof data === 'object') {
      const slots: string[] | undefined = data.available_slots || data.slots;
      if (Array.isArray(slots) && slots.length > 0) {
        return (
          <div className="mt-2 flex flex-wrap gap-1">
            {slots.slice(0, 10).map((s) => (
              <span
                key={s}
                className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-mono"
              >
                {s}
              </span>
            ))}
          </div>
        );
      }
      const entries = Object.entries(data).filter(
        ([k, v]) => k !== 'tenant_schema' && (typeof v === 'string' || typeof v === 'number')
      );
      if (entries.length > 0) {
        return (
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {entries.slice(0, 6).map(([k, v]) => (
              <div key={k} className="p-1.5 rounded bg-white border border-slate-200">
                <div className="text-[9px] uppercase text-slate-400 font-semibold">
                  {k.replace(/_/g, ' ')}
                </div>
                <div className="text-xs font-bold text-slate-800 truncate">{String(v)}</div>
              </div>
            ))}
          </div>
        );
      }
    }
    return null;
  };

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 px-4 py-3 rounded-full bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-lg hover:shadow-xl hover:scale-[1.02] transition text-xs font-bold"
        title="Open AI Assistant Chatbot"
      >
        <Bot className="w-4 h-4" />
        <span>AI Assistant</span>
      </button>
    );
  }

  return (
    <div
      className={`fixed bottom-5 right-5 z-40 bg-white rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden transition-all ${
        isExpanded ? 'w-[92vw] sm:w-[560px] h-[78vh]' : 'w-[92vw] sm:w-[390px] h-[520px]'
      }`}
    >
      {/* Header */}
      <div className="px-4 py-3 bg-gradient-to-r from-purple-600 to-indigo-600 text-white flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-white/15 flex items-center justify-center">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-bold flex items-center gap-1.5">
              <span>Siddhi AI Assistant</span>
              <Sparkles className="w-3 h-3 text-amber-300" />
            </div>
            <div className="text-[10px] text-purple-100">Natural language → Live API</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMessages((prev) => prev.slice(0, 1))}
            className="p-1.5 rounded-lg hover:bg-white/15"
            title="Clear chat"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setIsExpanded((v) => !v)}
            className="p-1.5 rounded-lg hover:bg-white/15"
            title={isExpanded ? 'Compact view' : 'Expand'}
          >
            {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="p-1.5 rounded-lg hover:bg-white/15"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Quick Prompts */}
      <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-1.5 overflow-x-auto shrink-0">
        {quickPrompts.map((qp) => (
          <button
            key={qp}
            type="button"
            onClick={() => sendMessage(qp)}
            disabled={loading}
            className="px-2.5 py-1 rounded-full bg-white border border-slate-200 hover:border-purple-300 hover:bg-purple-50 text-[11px] font-medium text-slate-700 whitespace-nowrap transition"
          >
            {qp}
          </button>
        ))}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-3 bg-slate-50/50">
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[88%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                m.role === 'user'
                  ? 'bg-purple-600 text-white rounded-br-none'
                  : 'bg-white border border-slate-200 text-slate-800 rounded-bl-none shadow-2xs'
              }`}
            >
              <div>{m.content}</div>
              {m.meta?.endpoint && (
                <div className="mt-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-mono">
                  <Terminal className="w-2.5 h-2.5 text-purple-600" />
                  <span>
                    {m.meta.api_called} → {m.meta.endpoint}
                  </span>
                </div>
              )}
              {m.meta?.data && renderStructuredData(m.meta.data)}
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex justify-start">
            <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-500 flex items-center gap-2">
              <div className="w-3.5 h-3.5 border-2 border-purple-600 border-t-transparent rounded-full animate-spin" />
              <span>Understanding query &amp; calling API...</span>
            </div>
          </div>
        )}
      </div>

      {/* Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="p-2.5 bg-white border-t border-slate-200 flex items-center gap-1.5 shrink-0"
      >
        {Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) && (
          <button
            type="button"
            onClick={toggleMic}
            className={`p-2 rounded-lg border transition ${
              isListening
                ? 'bg-rose-600 text-white border-rose-600 animate-pulse'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
            title="Speak query"
          >
            {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
        )}
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask e.g. Show today's appointments..."
          className="flex-1 px-3 py-2 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-purple-400"
        />
        <button
          type="submit"
          disabled={!input.trim() || loading}
          className="p-2 rounded-lg bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-50 transition"
          title="Send"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
