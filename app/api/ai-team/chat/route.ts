import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { AGENT_BY_ID } from '@/app/ai-team/agents'

const getSupabase = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

type WireAttachment = {
  kind: 'image' | 'document'
  mediaType: string
  dataBase64: string
}

type WireMessage = {
  role: 'user' | 'assistant'
  text: string
  attachments?: WireAttachment[]
}

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: string; data: string } }

type AnthropicMessageResponse = {
  content: Array<{ type: string; text?: string }>
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
}

function toBlocks(text: string, attachments?: WireAttachment[]): AnthropicBlock[] {
  const blocks: AnthropicBlock[] = []
  if (attachments) {
    for (const a of attachments) {
      if (a.kind === 'image') {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.dataBase64 } })
      } else {
        blocks.push({ type: 'document', source: { type: 'base64', media_type: a.mediaType, data: a.dataBase64 } })
      }
    }
  }
  if (text.trim()) {
    blocks.push({ type: 'text', text })
  }
  return blocks
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!token) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
    }

    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    )
    const { data: userData, error: userErr } = await anon.auth.getUser(token)
    if (userErr || !userData.user) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
    }

    const supabase = getSupabase()
    const { data: me } = await supabase
      .from('profiles')
      .select('name')
      .eq('id', userData.user.id)
      .maybeSingle()
    if (!me || !(me.name || '').includes('上野')) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    const agentId: string = body?.agentId
    const agent = AGENT_BY_ID[agentId]
    if (!agent) {
      return NextResponse.json({ ok: false, error: 'Unknown agent' }, { status: 400 })
    }

    if (!process.env.ANTHROPIC_API_KEY) {
      return NextResponse.json({ ok: false, error: 'ANTHROPIC_API_KEY is not set' }, { status: 500 })
    }

    const history: WireMessage[] = Array.isArray(body.history) ? body.history : []
    const message: string = typeof body.message === 'string' ? body.message : ''
    const attachments: WireAttachment[] = Array.isArray(body.attachments) ? body.attachments : []

    if (!message.trim() && attachments.length === 0) {
      return NextResponse.json({ ok: false, error: 'Message is required' }, { status: 400 })
    }

    const messages = [
      ...history.map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: toBlocks(m.text, m.attachments),
      })),
      {
        role: 'user' as const,
        content: toBlocks(message, attachments),
      },
    ]

    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 4096,
        system: [
          {
            type: 'text',
            text: agent.systemPrompt,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages,
      }),
    })

    if (!anthropicRes.ok) {
      const errText = await anthropicRes.text()
      return NextResponse.json(
        { ok: false, error: `Anthropic API error ${anthropicRes.status}: ${errText}` },
        { status: 500 }
      )
    }

    const response = (await anthropicRes.json()) as AnthropicMessageResponse
    const textBlock = response.content.find((b) => b.type === 'text' && typeof b.text === 'string')
    if (!textBlock || !textBlock.text) {
      return NextResponse.json({ ok: false, error: 'Claude API returned no text' }, { status: 500 })
    }

    return NextResponse.json({
      ok: true,
      text: textBlock.text,
      usage: {
        input_tokens: response.usage.input_tokens,
        output_tokens: response.usage.output_tokens,
        cache_read_tokens: response.usage.cache_read_input_tokens ?? 0,
        cache_create_tokens: response.usage.cache_creation_input_tokens ?? 0,
      },
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}
