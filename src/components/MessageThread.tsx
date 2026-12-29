'use client'

import { useState, useEffect, useRef, useTransition } from 'react'
import { Send } from 'lucide-react'
import { createClient } from '@/lib/supabase'
import { sendMessage } from '@/app/actions'
import { cn } from '@/lib/utils'
import type { Message } from '@/lib/types'

interface Props {
  threadId: string
  currentUserId: string
  initialMessages: Message[]
  /** A ready-made first line, offered only while the conversation is empty. */
  suggestedOpener?: string
}

export default function MessageThread({ threadId, currentUserId, initialMessages, suggestedOpener }: Props) {
  const [messages, setMessages] = useState<Message[]>(initialMessages)
  const [body, setBody] = useState('')
  const [isPending, startTransition] = useTransition()
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [lastSentId, setLastSentId] = useState<string | null>(null)

  // Landing in an empty conversation (e.g. straight after signing up to contact
  // someone) should put the cursor where the next action is.
  useEffect(() => {
    if (initialMessages.length === 0) inputRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Real-time subscription
  useEffect(() => {
    const supabase = createClient()
    const channel = supabase
      .channel(`thread:${threadId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `thread_id=eq.${threadId}` },
        (payload) => {
          setMessages((prev) => {
            // Deduplicate in case optimistic update already added it
            const incoming = payload.new as Message
            if (prev.some((m) => m.id === incoming.id)) return prev
            return [...prev, incoming]
          })
        }
      )
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [threadId])

  // Scroll to bottom when messages change
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: messages.length <= initialMessages.length ? 'instant' : 'smooth' })
  }, [messages]) // eslint-disable-line react-hooks/exhaustive-deps

  function handleSend(e: React.FormEvent) {
    e.preventDefault()
    const text = body.trim()
    if (!text) return
    setBody('')

    // Optimistic message
    const optimistic: Message = {
      id: `opt-${Date.now()}`,
      created_at: new Date().toISOString(),
      thread_id: threadId,
      sender_id: currentUserId,
      body: text,
    }
    setMessages((prev) => [...prev, optimistic])
    setFailed(null)

    startTransition(async () => {
      const res = await sendMessage(threadId, text)
      if (res && 'error' in res) {
        // Take the bubble back and return the text so nothing is lost.
        setMessages((prev) => prev.filter((m) => m.id !== optimistic.id))
        setBody(text)
        setFailed(res.error ?? 'Could not send. Please try again.')
      } else {
        setLastSentId(optimistic.id)
      }
    })
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      handleSend(e as unknown as React.FormEvent)
    }
  }

  return (
    <div className="flex h-full flex-col">
      {/* Messages */}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messages.length === 0 && (
          <div className="py-10 text-center text-sm text-slate-500">
            <p>Nothing sent yet. Write your first message below.</p>
            {suggestedOpener && !body && (
              <button
                type="button"
                onClick={() => {
                  setBody(suggestedOpener)
                  inputRef.current?.focus()
                }}
                className="mx-auto mt-3 block max-w-sm rounded-xl border border-sky-200 bg-sky-50 px-4 py-2.5 text-left text-sm text-sky-900 transition-colors hover:bg-sky-100"
              >
                <span className="block text-xs font-medium text-sky-700">Start with this</span>
                {suggestedOpener}
              </button>
            )}
          </div>
        )}
        {messages.map((m) => {
          const isMe = m.sender_id === currentUserId
          return (
            <div key={m.id} className={cn('flex', isMe ? 'justify-end' : 'justify-start')}>
              <div
                className={cn(
                  'max-w-[75%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed',
                  isMe
                    ? 'rounded-br-sm bg-sky-600 text-white'
                    : 'rounded-bl-sm bg-slate-100 text-slate-800'
                )}
              >
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
                <p className={cn('mt-1 text-right text-[10px]', isMe ? 'text-sky-200' : 'text-slate-400')}>
                  {m.id === lastSentId && 'Sent · '}
                  {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </p>
              </div>
            </div>
          )
        })}
        <div ref={bottomRef} />
      </div>

      {failed && (
        <p role="alert" className="border-t border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-700">
          {failed}
        </p>
      )}

      {/* Compose */}
      <form
        onSubmit={handleSend}
        className="flex items-end gap-2 border-t border-slate-200 bg-white px-4 py-3"
      >
        <textarea
          ref={inputRef}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Type a message…"
          aria-label="Message"
          rows={2}
          className="flex-1 resize-none rounded-xl border border-slate-200 px-4 py-2.5 text-sm placeholder-slate-400 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-100"
          style={{ maxHeight: '120px', overflowY: 'auto' }}
        />
        <button
          type="submit"
          disabled={!body.trim() || isPending}
          aria-label="Send message"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white transition-colors hover:bg-sky-700 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  )
}
