import { NextResponse } from 'next/server';
import { GoogleGenAI, Type, type Schema } from '@google/genai';
import type { FormAnalysis, SupportedLanguage } from '@/types/form';

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

const formAnalysisSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    issuingAuthority: { type: Type.STRING },
    estimatedTimeMinutes: { type: Type.INTEGER },
    requiredDocuments: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          whyNeeded: { type: Type.STRING },
          formatRules: { type: Type.STRING },
          isMandatory: { type: Type.BOOLEAN },
        },
        required: ['name', 'whyNeeded', 'formatRules', 'isMandatory'],
      },
    },
    sections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          title: { type: Type.STRING },
          plainSummary: { type: Type.STRING },
          commonMistakes: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          fields: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                label: { type: Type.STRING },
                explanation: { type: Type.STRING },
                exampleInput: { type: Type.STRING },
                isTricky: { type: Type.BOOLEAN },
              },
              required: ['label', 'explanation', 'exampleInput', 'isTricky'],
            },
          },
        },
        required: ['id', 'title', 'plainSummary', 'commonMistakes', 'fields'],
      },
    },
  },
  required: [
    'title',
    'issuingAuthority',
    'estimatedTimeMinutes',
    'requiredDocuments',
    'sections',
  ],
};

function buildSystemInstruction(language: SupportedLanguage): string {
  const baseInstruction = [
    'You are FormPilot, an expert assistant that helps everyday citizens understand complex government, banking, scholarship, and official PDF forms.',
    'Carefully inspect every page of the attached PDF form (including scanned text, checkboxes, tables, footnotes, and fine print).',
    'Break down every section and every field in plain, jargon-free language.',
    'Provide realistic Indian example values for each field (for example: realistic Indian names, addresses with PIN codes, 10-digit mobile numbers, DD/MM/YYYY dates, IFSC codes, or masked/sample formats for Aadhaar/PAN where relevant).',
    'Mark fields as isTricky: true when applicants commonly misunderstand them, when formatting is strict, or when conditional rules apply.',
    'Extract all explicit or implicit required documents, photographs, signatures, self-attestations, gazetted officer attestations, or fee receipts, specifying why each is needed, exact format/size/attestation rules, and whether it is mandatory.',
    'Highlight common mistakes in each section that frequently lead to form rejection or delays.',
    'Assign each section a short URL-friendly id (e.g. "section-1-personal-details") and estimate a realistic total completion time in minutes.',
  ].join(' ');

  if (language === 'hi') {
    return `${baseInstruction} IMPORTANT: Write all text values (title, issuingAuthority, whyNeeded, formatRules, plainSummary, commonMistakes, explanation, exampleInput, as well as document names, section titles, and field labels where helpful) in natural, everyday conversational Hindi using Devanagari script, while keeping standard terms like Aadhaar, PAN, IFSC, OTP, PDF, or Email easily understandable.`;
  }

  return baseInstruction;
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
 * Analyzes an uploaded PDF form using Gemini 2.5 Flash and returns a structured FormAnalysis JSON payload.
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

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { error: 'Invalid request body. Expected multipart/form-data.' },
        { status: 400 }
      );
    }

    const file = formData.get('file');
    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { error: 'A PDF file is required under the "file" field.' },
        { status: 400 }
      );
    }

    const isPdfMime = file.type === 'application/pdf';
    const isPdfName = file.name.toLowerCase().endsWith('.pdf');
    if (!isPdfMime && !isPdfName) {
      return NextResponse.json(
        { error: 'Invalid file type. Only PDF files are supported.' },
        { status: 400 }
      );
    }

    if (file.size === 0) {
      return NextResponse.json(
        { error: 'Uploaded PDF file is empty.' },
        { status: 400 }
      );
    }

    if (file.size >= MAX_FILE_SIZE_BYTES) {
      return NextResponse.json(
        { error: 'File size must be under 10MB.' },
        { status: 400 }
      );
    }

    const rawLanguage = formData.get('language');
    const language: SupportedLanguage = rawLanguage === 'hi' ? 'hi' : 'en';

    const arrayBuffer = await file.arrayBuffer();
    const base64Pdf = Buffer.from(arrayBuffer).toString('base64');

    const ai = new GoogleGenAI({ apiKey });

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: 'application/pdf',
                data: base64Pdf,
              },
            },
            {
              text:
                language === 'hi'
                  ? 'Analyze this PDF form completely and respond in conversational Hindi (Devanagari) as instructed.'
                  : 'Analyze this PDF form completely and return the structured breakdown.',
            },
          ],
        },
      ],
      config: {
        systemInstruction: buildSystemInstruction(language),
        responseMimeType: 'application/json',
        responseSchema: formAnalysisSchema,
      },
    });

    const responseText = response.text;
    if (!responseText) {
      return NextResponse.json(
        { error: 'Gemini returned an empty response.' },
        { status: 500 }
      );
    }

    let analysis: FormAnalysis;
    try {
      analysis = JSON.parse(responseText) as FormAnalysis;
    } catch {
      return NextResponse.json(
        { error: 'Failed to parse structured JSON from Gemini response.' },
        { status: 500 }
      );
    }

    return NextResponse.json(analysis, { status: 200 });
  } catch (error) {
    if (isRateLimitError(error)) {
      return NextResponse.json(
        { error: 'Rate limit or quota exceeded. Please try again shortly.' },
        { status: 429 }
      );
    }

    const message =
      error instanceof Error ? error.message : 'An unexpected error occurred while analyzing the PDF.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
