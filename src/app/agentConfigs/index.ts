import type { RealtimeAgent } from '@openai/agents/realtime';
import { chatSupervisorScenario } from './chatSupervisor';
import { customerServiceRetailScenario } from './customerServiceRetail';
import { simpleHandoffScenario } from './simpleHandoff';
import { webSearchAgent } from './webSearch';

// Map of scenario key -> array of RealtimeAgent objects
export const allAgentSets: Record<string, RealtimeAgent[]> = {
  simpleHandoff: simpleHandoffScenario,
  customerServiceRetail: customerServiceRetailScenario,
  chatSupervisor: chatSupervisorScenario,
};

export function getAgentSets(webSearchEnabled: boolean): Record<string, RealtimeAgent[]> {
  return webSearchEnabled ? { ...allAgentSets, webSearch: [webSearchAgent] } : allAgentSets;
}

export const defaultAgentSetKey = 'chatSupervisor';
