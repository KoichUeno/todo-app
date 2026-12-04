'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Loader2, Paperclip, Send, Trash2, X, FileText } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { AGENTS, type Agent } from './agents'

type Attachment = {
  id: string
  kind: 'image' | 'document'
  mediaType: string
  name: string
  dataBase64: string
}

type ChatMessage = {
  role: 'user' | 'assistant'
  text: string
  attachments?: Attachment[]
  at: number
}

type Histories = Record<string, ChatMessage[]>

const STORAGE_KEY = 'ai-team-histories:v1'
const MAX_FILE_SIZE = 3 * 1024 * 1024

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

export default function AiTeamPage() {
  const router = useRouter()
  const [authorized, setAuthorized] = useState<boolean | null>(null)
  const [selectedId, setSelectedId] = useState(AGENTS[0].id)
  const [histories, setHistories] = useState<Histories>({})
  const [input, setInput] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)

  useEffect(() => {
    ;(async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { router.replace('/auth'); return }
      const res = await fetch('/api/profiles', {
        headers: { authorization: `Bearer ${session.access_token}` },
      })
      if (!res.ok) { setAuthorized(false); return }
      const profiles = await res.json()
      const me = Array.isArray(profiles)
        ? profiles.find((p: { id: string }) => p.id === session.user.id)
        : null
      setAuthorized(me && (me.name || '').includes('上野'))
    })()
  }, [router])

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) setHistories(JSON.parse(raw))
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    try {
      const stripped: Histories = {}
      for (const [k, msgs] of Object.entries(histories)) {
        stripped[k] = msgs.map((m) => ({
          role: m.role,
          text: m.text,
          at: m.at,
        }))
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stripped))
    } catch { /* QuotaExceeded */ }
  }, [histories])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [histories, selectedId])

  const selectedAgent: Agent = AGENTS.find((a) => a.id === selectedId) ?? AGENTS[0]
  const currentHistory = histories[selectedId] ?? []

  const handleFilePick = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files) return
    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_SIZE) {
        setError(`${file.name} は3MBを超えています`)
        continue
      }
      const isImage = file.type.startsWith('image/')
      const isPdf = file.type === 'application/pdf'
      if (!isImage && !isPdf) {
        setError(`${file.name}: 画像またはPDFのみ対応しています`)
        continue
      }
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result as string
        const dataBase64 = result.split(',')[1]
        setPendingAttachments((prev) => [
          ...prev,
          {
            id: uid(),
            kind: isImage ? 'image' : 'document',
            mediaType: file.type,
            name: file.name,
            dataBase64,
          },
        ])
      }
      reader.readAsDataURL(file)
    }
    e.target.value = ''
  }, [])

  const removeAttachment = useCallback((id: string) => {
    setPendingAttachments((prev) => prev.filter((a) => a.id !== id))
  }, [])

  const send = useCallback(async () => {
    const text = input.trim()
    if (!text && pendingAttachments.length === 0) return
    if (sending) return

    setError(null)
    const userMsg: ChatMessage = {
      role: 'user',
      text,
      attachments: pendingAttachments.length > 0 ? [...pendingAttachments] : undefined,
      at: Date.now(),
    }

    const prevHistory = histories[selectedId] ?? []
    setHistories((h) => ({ ...h, [selectedId]: [...prevHistory, userMsg] }))
    setInput('')
    setPendingAttachments([])
    setSending(true)

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { setError('セッションが切れました'); setSending(false); return }

      const wireHistory = prevHistory.slice(-20).map((m) => ({
        role: m.role,
        text: m.text,
        attachments: m.attachments?.map((a) => ({
          kind: a.kind,
          mediaType: a.mediaType,
          dataBase64: a.dataBase64,
        })),
      }))

      const wireAttachments = userMsg.attachments?.map((a) => ({
        kind: a.kind,
        mediaType: a.mediaType,
        dataBase64: a.dataBase64,
      }))

      const res = await fetch('/api/ai-team/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          agentId: selectedId,
          history: wireHistory,
          message: text,
          attachments: wireAttachments,
        }),
      })

      const data = await res.json()
      if (!data.ok) {
        setError(data.error || 'エラーが発生しました')
        setSending(false)
        return
      }

      const assistantMsg: ChatMessage = {
        role: 'assistant',
        text: data.text,
        at: Date.now(),
      }
      setHistories((h) => ({
        ...h,
        [selectedId]: [...(h[selectedId] ?? []), assistantMsg],
      }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ネットワークエラー')
    } finally {
      setSending(false)
    }
  }, [input, pendingAttachments, sending, histories, selectedId])

  const clearHistory = useCallback(() => {
    setHistories((h) => ({ ...h, [selectedId]: [] }))
  }, [selectedId])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        send()
      }
    },
    [send]
  )

  if (authorized === null) {
    return (
      <div className="flex items-center justify-center h-screen">
        <Loader2 className="animate-spin text-gray-400" size={32} />
      </div>
    )
  }

  if (authorized === false) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4">
        <p className="text-gray-600">このページへのアクセス権限がありません</p>
        <button onClick={() => router.push('/')} className="text-blue-600 underline">
          タスク一覧に戻る
        </button>
      </div>
    )
  }

  return (
    <div className="flex h-screen bg-gray-50">
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/30 z-20 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      <aside
        className={`
          fixed inset-y-0 left-0 z-30 w-72 bg-white border-r border-gray-200 flex flex-col
          transform transition-transform duration-200
          lg:static lg:translate-x-0
          ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
      >
        <div className="p-4 border-b border-gray-200">
          <button
            onClick={() => router.push('/')}
            className="flex items-center gap-2 text-sm text-gray-500 hover:text-gray-800 mb-3"
          >
            <ArrowLeft size={16} />
            タスク一覧へ
          </button>
          <h1 className="text-lg font-bold text-gray-800">AI チーム</h1>
          <p className="text-xs text-gray-400 mt-1">上野会計事務所 専門エージェント</p>
        </div>

        <nav className="flex-1 overflow-y-auto py-2">
          {AGENTS.map((agent) => (
            <button
              key={agent.id}
              onClick={() => {
                setSelectedId(agent.id)
                setSidebarOpen(false)
              }}
              className={`w-full text-left px-4 py-3 flex items-center gap-3 transition-colors ${
                selectedId === agent.id ? 'bg-gray-100' : 'hover:bg-gray-50'
              }`}
              style={{
                borderLeft: selectedId === agent.id ? `4px solid ${agent.color}` : '4px solid transparent',
              }}
            >
              <span
                className="flex items-center justify-center w-9 h-9 rounded-full text-lg shrink-0"
                style={{ backgroundColor: agent.color + '18', color: agent.color }}
              >
                {agent.icon}
              </span>
              <div className="min-w-0">
                <div className="font-semibold text-sm text-gray-800 truncate">{agent.name}</div>
                <div className="text-xs text-gray-400 truncate">{agent.title}</div>
              </div>
            </button>
          ))}
        </nav>
      </aside>

      <main className="flex-1 flex flex-col min-w-0">
        <header className="bg-white border-b border-gray-200 px-4 py-3 flex items-center gap-3 shrink-0">
          <button
            className="lg:hidden text-gray-500 hover:text-gray-800"
            onClick={() => setSidebarOpen(true)}
          >
            <svg width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 12h18M3 6h18M3 18h18" />
            </svg>
          </button>
          <span
            className="flex items-center justify-center w-10 h-10 rounded-full text-xl"
            style={{ backgroundColor: selectedAgent.color + '18', color: selectedAgent.color }}
          >
            {selectedAgent.icon}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-bold text-gray-800 truncate">{selectedAgent.title}</h2>
            <p className="text-xs text-gray-400">{selectedAgent.name}</p>
          </div>
          {currentHistory.length > 0 && (
            <button
              onClick={clearHistory}
              className="text-gray-400 hover:text-red-500 transition-colors p-2"
              title="会話をクリア"
            >
              <Trash2 size={18} />
            </button>
          )}
        </header>

        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
          {currentHistory.length === 0 && (
            <div className="flex flex-col items-center justify-center h-full text-gray-300 gap-3">
              <span className="text-5xl" style={{ color: selectedAgent.color + '60' }}>
                {selectedAgent.icon}
              </span>
              <p className="text-sm text-gray-400">{selectedAgent.title}に質問してください</p>
            </div>
          )}
          {currentHistory.map((msg, i) => (
            <div key={`${msg.at}-${i}`} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] lg:max-w-[70%] rounded-2xl px-4 py-3 ${
                  msg.role === 'user'
                    ? 'bg-gray-100 text-gray-800'
                    : 'bg-white border border-gray-200 text-gray-800'
                }`}
                style={
                  msg.role === 'assistant'
                    ? { borderLeftWidth: '3px', borderLeftColor: selectedAgent.color }
                    : undefined
                }
              >
                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2">
                    {msg.attachments.map((a) => (
                      <div key={a.id} className="flex items-center gap-1 text-xs bg-gray-200 rounded px-2 py-1">
                        {a.kind === 'image' ? (
                          <img
                            src={`data:${a.mediaType};base64,${a.dataBase64}`}
                            alt={a.name}
                            className="w-16 h-16 object-cover rounded"
                          />
                        ) : (
                          <>
                            <FileText size={14} className="text-red-500" />
                            <span className="truncate max-w-[120px]">{a.name}</span>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div className="whitespace-pre-wrap text-sm leading-relaxed">{msg.text}</div>
              </div>
            </div>
          ))}
          {sending && (
            <div className="flex justify-start">
              <div
                className="flex items-center gap-2 bg-white border border-gray-200 rounded-2xl px-4 py-3 text-sm text-gray-400"
                style={{ borderLeftWidth: '3px', borderLeftColor: selectedAgent.color }}
              >
                <Loader2 className="animate-spin" size={16} />
                考え中...
              </div>
            </div>
          )}
        </div>

        {error && (
          <div className="mx-4 mb-2 bg-red-50 border border-red-200 text-red-600 text-sm rounded-lg px-4 py-2 flex items-center justify-between">
            <span>{error}</span>
            <button onClick={() => setError(null)}>
              <X size={16} />
            </button>
          </div>
        )}

        <div className="bg-white border-t border-gray-200 p-3 shrink-0">
          {pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {pendingAttachments.map((a) => (
                <div key={a.id} className="flex items-center gap-1 bg-gray-100 rounded-lg px-2 py-1 text-xs">
                  {a.kind === 'image' ? (
                    <img
                      src={`data:${a.mediaType};base64,${a.dataBase64}`}
                      alt={a.name}
                      className="w-8 h-8 object-cover rounded"
                    />
                  ) : (
                    <FileText size={14} className="text-red-500" />
                  )}
                  <span className="truncate max-w-[100px]">{a.name}</span>
                  <button onClick={() => removeAttachment(a.id)} className="text-gray-400 hover:text-red-500">
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <button
              onClick={() => fileInputRef.current?.click()}
              className="text-gray-400 hover:text-gray-600 p-2 shrink-0"
              title="ファイルを添付"
            >
              <Paperclip size={20} />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              multiple
              className="hidden"
              onChange={handleFilePick}
            />
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={`${selectedAgent.name}に質問...`}
              rows={2}
              className="flex-1 resize-none rounded-xl border border-gray-300 px-4 py-2 text-sm focus:outline-none focus:border-gray-400 max-h-32 overflow-y-auto"
              disabled={sending}
            />
            <button
              onClick={send}
              disabled={sending || (!input.trim() && pendingAttachments.length === 0)}
              className="p-2 rounded-xl text-white shrink-0 transition-colors disabled:opacity-40"
              style={{ backgroundColor: selectedAgent.color }}
              title="送信"
            >
              {sending ? <Loader2 className="animate-spin" size={20} /> : <Send size={20} />}
            </button>
          </div>
          <p className="text-xs text-gray-300 mt-1 text-center">
            Enter で送信 / Shift+Enter で改行 / 画像・PDFを添付可能（3MB以下）
          </p>
        </div>
      </main>
    </div>
  )
}
