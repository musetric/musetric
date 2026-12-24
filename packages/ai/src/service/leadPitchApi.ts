export const analyzeLeadPitchApiName = 'musetricAiAnalyzeLeadPitch';

export type BrowserAnalyzeLeadPitchRequest = {
  attemptId: string;
  attemptUrl: string;
  outputs: string[];
};
