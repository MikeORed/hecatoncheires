export interface RearmBreakerResponse {
  agentId: string;
  configName: string;
  previousState: 'armed' | 'tripped';
  rearmedAt: string;
  restoredGrantCount: number;
  skippedExpiredCount: number;
}
