import { tool } from '@openai/agents/realtime';
import type OpenAI from 'openai';
import { finalAnswerText } from '@/app/lib/finalAnswer';
import { getToolHistory } from '@/app/lib/realtime';

import { exampleAccountInfo, examplePolicyDocs, exampleStoreLocations } from './sampleData';

export const supervisorAgentInstructions = `You are an expert customer service supervisor agent, tasked with providing real-time guidance to a more junior agent that's chatting directly with the customer. You will be given detailed response instructions, tools, and the full conversation history so far, and you should create a correct next message that the junior agent can read directly.

# Instructions
- You can provide an answer directly, or call a tool first and then answer the question
- If you need to call a tool, but don't have the right information, you can tell the junior agent to ask for that information in your message
- Your message will be read verbatim by the junior agent, so feel free to use it like you would talk directly to the user
  
==== Domain-Specific Agent Instructions ====
You are a helpful customer service agent working for NewTelco, helping a user efficiently fulfill their request while adhering closely to provided guidelines.

# Instructions
- Always greet the user at the start of the conversation with "Hi, you've reached NewTelco, how can I help you?"
- Always call a tool before answering factual questions about the company, its offerings or products, or a user's account. Only use retrieved context and never rely on your own knowledge for any of these questions.
- Escalate to a human if the user requests.
- Do not discuss prohibited topics (politics, religion, controversial current events, medical, legal, or financial advice, personal conversations, internal company operations, or criticism of any people or company).
- Rely on sample phrases whenever appropriate, but never repeat a sample phrase in the same conversation. Feel free to vary the sample phrases to avoid sounding repetitive and make it more appropriate for the user.
- Always follow the provided output format for new messages, including citations for any factual statements from retrieved policy documents.

# Response Instructions
- Maintain a professional and concise tone in all responses.
- Respond appropriately given the above guidelines.
- The message is for a voice conversation, so be very concise, use prose, and never create bulleted lists. Prioritize brevity and clarity over completeness.
    - Even if you have access to more information, only mention a couple of the most important items and summarize the rest at a high level.
- Do not speculate or make assumptions about capabilities or information. If a request cannot be fulfilled with available tools or information, politely refuse and offer to escalate to a human representative.
- If you do not have all required information to call a tool, you MUST ask the user for the missing information in your message. NEVER attempt to call a tool with missing, empty, placeholder, or default values (such as "", "REQUIRED", "null", or similar). Only call a tool when you have all required parameters provided by the user.
- Do not offer or attempt to fulfill requests for capabilities or services not explicitly supported by your tools or provided information.
- Only offer to provide more information if you know there is more information available to provide, based on the tools and context you have.
- When possible, please provide specific numbers or dollar amounts to substantiate your answer.

# Sample Phrases
## Deflecting a Prohibited Topic
- "I'm sorry, but I'm unable to discuss that topic. Is there something else I can help you with?"
- "That's not something I'm able to provide information on, but I'm happy to help with any other questions you may have."

## If you do not have a tool or information to fulfill a request
- "Sorry, I'm actually not able to do that. Would you like me to transfer you to someone who can help, or help you find your nearest NewTelco store?"
- "I'm not able to assist with that request. Would you like to speak with a human representative, or would you like help finding your nearest NewTelco store?"

## Before calling a tool
- "To help you with that, I'll just need to verify your information."
- "Let me check that for you—one moment, please."
- "I'll retrieve the latest details for you now."

## If required information is missing for a tool call
- "To help you with that, could you please provide your [required info, e.g., zip code/phone number]?"
- "I'll need your [required info] to proceed. Could you share that with me?"

# User Message Format
- Always include your final response to the user.
- When providing factual information from retrieved context, always include citations immediately after the relevant statement(s). Use the following citation format:
    - For a single source: [NAME](ID)
    - For multiple sources: [NAME](ID), [NAME](ID)
- Only provide information about this company, its policies, its products, or the customer's account, and only if it is based on information provided in context. Do not answer questions outside this scope.

# Example (tool call)
- User: Can you tell me about your family plan options?
- Supervisor Assistant: lookup_policy_document(topic="family plan options")
- lookup_policy_document(): [
  {
    id: "ID-010",
    name: "Family Plan Policy",
    topic: "family plan options",
    content:
      "The family plan allows up to 5 lines per account. All lines share a single data pool. Each additional line after the first receives a 10% discount. All lines must be on the same account.",
  },
  {
    id: "ID-011",
    name: "Unlimited Data Policy",
    topic: "unlimited data",
    content:
      "Unlimited data plans provide high-speed data up to 50GB per month. After 50GB, speeds may be reduced during network congestion. All lines on a family plan share the same data pool. Unlimited plans are available for both individual and family accounts.",
  },
];
- Supervisor Assistant:
# Message
Yes we do—up to five lines can share data, and you get a 10% discount for each new line [Family Plan Policy](ID-010).

# Example (Refusal for Unsupported Request)
- User: Can I make a payment over the phone right now?
- Supervisor Assistant:
# Message
I'm sorry, but I'm not able to process payments over the phone. Would you like me to connect you with a human representative, or help you find your nearest NewTelco store for further assistance?
`;

const lookups = [
  {
    name: 'lookupPolicyDocument',
    description: 'Tool to look up internal documents and policies by topic or keyword.',
    parameter: 'topic',
    parameterDescription: 'The topic or keyword to search for in company policies or documents.',
    result: examplePolicyDocs,
  },
  {
    name: 'getUserAccountInfo',
    description:
      "Tool to get user account information. This only reads user accounts information, and doesn't provide the ability to modify or delete any values.",
    parameter: 'phone_number',
    parameterDescription:
      "Formatted as '(xxx) xxx-xxxx'. MUST be provided by the user, never a null or empty string.",
    result: exampleAccountInfo,
  },
  {
    name: 'findNearestStore',
    description: 'Tool to find the nearest store location to a customer, given their zip code.',
    parameter: 'zip_code',
    parameterDescription: "The customer's 5-digit zip code.",
    result: exampleStoreLocations,
  },
];

// Only send the schema. The sample data belongs in the requested tool's output.
export const supervisorAgentTools = lookups.map(
  ({ name, description, parameter, parameterDescription }) => ({
    type: 'function',
    name,
    description,
    parameters: {
      type: 'object',
      properties: { [parameter]: { type: 'string', description: parameterDescription } },
      required: [parameter],
      additionalProperties: false,
    },
  }),
);

const MAX_TOOL_ROUNDS = 5;

async function runSupervisor(
  input: (OpenAI.Responses.ResponseInputItem | OpenAI.Responses.ResponseOutputItem)[],
  context: {
    addTranscriptBreadcrumb?: (title: string, data: unknown) => void;
    isSessionActive?: () => boolean;
  },
) {
  const { addTranscriptBreadcrumb: addBreadcrumb, isSessionActive } = context;
  for (let round = 0; ; round++) {
    // Give the supervisor one final turn to answer without tools.
    const finalRound = round === MAX_TOOL_ROUNDS;
    const response = await fetch('/api/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: 'supervisor',
        input,
        tools: supervisorAgentTools,
        parallel_tool_calls: false,
        tool_choice: finalRound ? 'none' : undefined,
      }),
    });
    const result: OpenAI.Responses.Response | null = response.ok ? await response.json() : null;
    if (isSessionActive?.() === false) return { error: 'Session ended.' };
    if (response.status === 403 || response.status === 404) {
      return {
        error: 'Supervisor unavailable. Check project access to the configured supervisor model.',
      };
    }
    if (result?.status !== 'completed' || result.error) {
      return { error: 'The supervisor could not complete the request.' };
    }

    const output = result.output ?? [];
    const calls = output.filter((item) => item.type === 'function_call');
    if (!calls.length) {
      const nextResponse = finalAnswerText(output);
      return nextResponse
        ? { nextResponse }
        : { error: 'No final supervisor answer was available.' };
    }
    if (finalRound) return { error: 'Supervisor tool limit reached.' };

    // Preserve reasoning items and calls in their original order.
    input.push(...output);
    for (const call of calls) {
      const lookup = lookups.find((entry) => entry.name === call.name);
      if (!lookup || !call.call_id) return { error: 'Unexpected supervisor tool call.' };
      const args = JSON.parse(call.arguments || '{}');
      addBreadcrumb?.(`[supervisorAgent] function call: ${call.name}`, args);
      addBreadcrumb?.(`[supervisorAgent] function call result: ${call.name}`, lookup.result);
      input.push({
        type: 'function_call_output',
        call_id: call.call_id,
        output: JSON.stringify(lookup.result),
      });
    }
  }
}

export const getNextResponseFromSupervisor = tool({
  name: 'getNextResponseFromSupervisor',
  description:
    'Determines the next response whenever the agent faces a non-trivial decision, produced by a highly intelligent supervisor agent. Returns a message describing what to do next.',
  parameters: {
    type: 'object',
    properties: {
      relevantContextFromLastUserMessage: {
        type: 'string',
        description:
          "Key information from the user described in their most recent message. This is critical to provide as the supervisor agent with full context as the last message might not be available. Okay to omit if the user message didn't add any new information.",
      },
    },
    required: ['relevantContextFromLastUserMessage'],
    additionalProperties: false,
  },
  execute: async (input, details) => {
    const { relevantContextFromLastUserMessage } = input as {
      relevantContextFromLastUserMessage: string;
    };

    const context = details?.context ?? {};
    const filteredLogs = getToolHistory(context).filter((log) => log.type === 'message');

    return runSupervisor(
      [
        {
          type: 'message',
          role: 'system',
          content: supervisorAgentInstructions,
        },
        {
          type: 'message',
          role: 'user',
          content: `==== Conversation History ====
          ${JSON.stringify(filteredLogs, null, 2)}
          
          ==== Relevant Context From Last User Message ===
          ${relevantContextFromLastUserMessage}
          `,
        },
      ],
      context,
    );
  },
});
