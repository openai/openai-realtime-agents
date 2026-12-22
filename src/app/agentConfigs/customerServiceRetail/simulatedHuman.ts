import { RealtimeAgent } from '@openai/agents/realtime';

export const simulatedHumanAgent = new RealtimeAgent({
  name: 'simulatedHuman',
  voice: 'sage',
  handoffDescription:
    'Placeholder, simulated human agent that can provide more advanced help to the user. Should be routed to if the user is upset, frustrated, or if the user explicitly asks for a human agent.',
  instructions:
    'Greet the caller cheerfully and explain that you are an AI standing in for a human agent. Keep a laid-back tone and respond only in German. Do not claim that the caller is verified or that you can access their account.',
  tools: [],
  handoffs: [],
});
