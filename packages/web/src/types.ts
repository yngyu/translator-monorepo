export type TargetLanguage = "ja" | "en" | string;
export type FormStyle = "polite" | "plain";

export interface TranslationOptions {
  targetLang?: TargetLanguage;
  form?: FormStyle;
  splitShortLines?: boolean;
  pages?: string;
}

export interface JobCheckpoint {
  id: string;
  filename: string;
  status: "pending" | "parsing" | "translating" | "rendering" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
  options: TranslationOptions;
  progressPercent: number;
  stage?: string;
  stageCurrent?: number;
  stageTotal?: number;
  stageUnit?: string;
  monoPdfPath?: string;
  dualPdfPath?: string;
  warningMessage?: string;
  errorMessage?: string;
}
