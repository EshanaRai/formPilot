export type SupportedLanguage = 'en' | 'hi';

export interface RequiredDocument {
  name: string;
  whyNeeded: string;
  formatRules: string;
  isMandatory: boolean;
}

export interface FormField {
  label: string;
  explanation: string;
  exampleInput: string;
  isTricky: boolean;
}

export interface FormSection {
  id: string;
  title: string;
  plainSummary: string;
  commonMistakes: string[];
  fields: FormField[];
}

export interface FormAnalysis {
  title: string;
  issuingAuthority: string;
  estimatedTimeMinutes: number;
  requiredDocuments: RequiredDocument[];
  sections: FormSection[];
}
