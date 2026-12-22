import { simpleHandoffScenario } from './simpleHandoff';
import { customerServiceRetailScenario } from './customerServiceRetail';
import { chatSupervisorScenario } from './chatSupervisor';
import { webSearchAgent } from './webSearch';

import type { RealtimeAgent } from '@openai/agents/realtime';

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
