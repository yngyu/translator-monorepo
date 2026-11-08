export type TargetLanguage = "ja" | "en" | string;
export type FormStyle = "polite" | "plain";

export interface TranslationOptions {
  targetLang?: TargetLanguage;
  form?: FormStyle;
  bilingual?: boolean;
}

export interface ClientConfig {
  apiUrl: string;
  apiKey?: string;
  modelName?: string;
  timeoutMs?: number;
}

export interface TranslationBlock {
  id: string;
  original: string;
  translated?: string;
  isTranslatable: boolean;
  prefix?: string;
  pageNumber?: number;
}

export interface JobCheckpoint {
  id: string;
  filename: string;
  status: "pending" | "parsing" | "translating" | "rendering" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
  options: TranslationOptions;
  totalPages: number;
  currentPage: number;
  totalBlocks: number;
  translatedBlocks: number;
  progressPercent: number;
  errorMessage?: string;
  // Checkpoint: page -> blocks
  pages: {
    pageNumber: number;
    blocks: TranslationBlock[];
  }[];
}
