export interface ImageInput {
  base64: string;
  mime: string;
}

export type OutputSize = 'auto' | '2048x2048' | '2048x1152' | '3840x2160' | '2160x3840';
export type OutputQuality = 'auto' | 'low' | 'medium' | 'high';
export type OutputFormat = 'png' | 'jpeg' | 'webp';

export interface GenerateInput {
  modelImage: ImageInput;
  topImage: ImageInput;
  bottomImage: ImageInput;
  prompt: string;
  size?: OutputSize;
  quality?: OutputQuality;
  format?: OutputFormat;
  /** 任務的處理期限。到期後 provider 要停止呼叫與重試（目前只有 openai 有實作）。 */
  signal: AbortSignal;
}

export interface GenerateOutput {
  base64: string;
  mime: string;
  tokens: number;
}

export interface ImageProvider {
  generate(input: GenerateInput): Promise<GenerateOutput>;
}
