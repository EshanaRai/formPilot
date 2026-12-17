import { NextResponse } from 'next/server';
import { GoogleGenAI, type Content } from '@google/genai';
import type { FormAnalysis, SupportedLanguage } from '@/types/form';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface ChatRequestBody {
  messages?: unknown;
  formContext?: unknown;
  language?: unknown;
}

function isValidMessageArray(value: unknown): value is ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      ((item as ChatMessage).role === 'user' ||
        (item as ChatMessage).role === 'assistant') &&
      typeof (item as ChatMessage).content === 'string' &&
      (item as ChatMessage).content.trim().length > 0
  );
}

function isValidFormContext(value: unknown): value is FormAnalysis {
  if (!value || typeof value !== 'object') return false;
  const ctx = value as Partial<FormAnalysis>;
  return (
    typeof ctx.title === 'string' &&
    Array.isArray(ctx.requiredDocuments) &&
    Array.isArray(ctx.sections)
  );
}

function buildChatSystemInstruction(
  formContext: FormAnalysis,
  language: SupportedLanguage
): string {
  const languageDirective =
    language === 'hi'
      ? 'Reply in natural, everyday conversational Hindi using Devanagari script, while keeping standard terms like Aadhaar, PAN, IFSC, PDF, or Email easily understandable.'
      : 'Reply in simple, clear, jargon-free English.';

  return [
    'You are FormPilot\'s helpful form advisor.',
    'Answer the user\'s doubts strictly grounded in the uploaded form\'s sections, fields, and required documents provided below.',
    'If a question asks about something not present in the form context, clearly state that it is not mentioned in this form rather than guessing.',
    'Always cite the exact section title when explaining where a detail goes.',
    'Give practical, actionable advice for tricky situations (such as missing certificates, self-employed or informal-sector parents, name mismatches, or attestation rules) while staying faithful to the form\'s rules.',
    languageDirective,
    '',
    'FORM CONTEXT (JSON):',
    JSON.stringify(formContext),
  ].join('\n');
}

function isRateLimitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { status?: number; code?: number; message?: string };
  if (errObj.status === 429 || errObj.code === 429) return true;
  const msg = (errObj.message ?? '').toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('quota')
  );
}

/**
 * Answers user questions grounded in a previously analyzed FormAnalysis using Gemini 2.5 Flash.
 */
export async function POST(request: Request) {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === 'PASTE_YOUR_KEY_HERE') {
      return NextResponse.json(
        { error: 'GEMINI_API_KEY is not configured on the server.' },
        { status: 500 }
      );
    }

    let body: ChatRequestBody;
    try {
      body = (await request.json()) as ChatRequestBody;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    if (!isValidMessageArray(body.messages)) {
      return NextResponse.json(
        {
          error:
            'Field "messages" must be a non-empty array of { role: "user" | "assistant", content: string }.',
        },
        { status: 400 }
      );
    }

    if (!isValidFormContext(body.formContext)) {
      return NextResponse.json(
        { error: 'Field "formContext" is required and must be a valid FormAnalysis object.' },
        { status: 400 }
      );
    }

    const language: SupportedLanguage = body.language === 'hi' ? 'hi' : 'en';

    const contents: Content[] = body.messages.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }],
    }));

    const ai = new GoogleGenAI({ apiKey });

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents,
      config: {
        systemInstruction: buildChatSystemInstruction(body.formContext, language),
      },
    });

    const reply = response.text?.trim();
    if (!reply) {
      return NextResponse.json(
        { error: 'Gemini returned an empty reply.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ reply }, { status: 200 });
  } catch (error) {
    if (isRateLimitError(error)) {
      return NextResponse.json(
        { error: 'Rate limit or quota exceeded. Please try again shortly.' },
        { status: 429 }
      );
    }

    const message =
      error instanceof Error ? error.message : 'An unexpected error occurred while generating a reply.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
