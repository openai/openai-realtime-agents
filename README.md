# Realtime API Agents Demo

This is a demonstration of more advanced patterns for voice agents, using the OpenAI Realtime API and the OpenAI Agents SDK. 

## About the OpenAI Agents SDK

This project uses the [OpenAI Agents SDK](https://github.com/openai/openai-agents-js), a toolkit for building, managing, and deploying advanced AI agents. The SDK provides:

- A unified interface for defining agent behaviors and tool integrations.
- Built-in support for agent orchestration, state management, and event handling.
- Easy integration with the OpenAI Realtime API for low-latency, streaming interactions.
- Extensible patterns for multi-agent collaboration, handoffs, tool use, and guardrails.

For full documentation, guides, and API references, see the official [OpenAI Agents SDK Documentation](https://github.com/openai/openai-agents-js#readme).

The [earlier implementation without the Agents SDK](https://github.com/openai/openai-realtime-agents/tree/without-agents-sdk) is a historical example.

There are two main patterns demonstrated:
1. In the **Chat-Supervisor** pattern, a voice agent handles conversation and asks a text supervisor to use tools or answer complex questions.
2. **Sequential Handoff:** Specialized agents (powered by realtime api) transfer the user between them to handle specific user intents. This is great for customer service, where user intents can be handled sequentially by specialist models that excel in a specific domains. This helps avoid the model having all instructions and tools in a single agent, which can degrade performance.

## Setup

- Install dependencies with `npm ci` on Node.js 22 or later. Run `npm test` for offline checks with synthetic conversations and mocked API responses.
- Add your `OPENAI_API_KEY` to your env. Either add it to your `.bash_profile` or equivalent, or copy `.env.sample` to `.env` and add it there.
- Start the server with `npm run dev`. The demo makes billable API calls. Keep it local or protect both API routes with authentication and rate limits before deployment.
- Open your browser to [http://localhost:3000](http://localhost:3000). It should default to the `chatSupervisor` Agent Config.
- You can change examples via the "Scenario" dropdown in the top right.

The [server](src/app/api/session/route.ts) mints a short-lived client secret. The browser passes its `value` to the Agents SDK, which connects via WebRTC. Both use the [shared session settings](src/app/lib/realtime.ts) for `gpt-realtime-2.1` with `gpt-live-transcribe` for input transcripts. This is a speech-to-speech session. The push-to-talk control switches between manual commits and automatic voice activity detection. [Standalone live transcription sessions](https://developers.openai.com/api/docs/guides/realtime-transcription) require manual commits.

The demo records both sides of the conversation locally using the same microphone stream as the SDK. Audio playback only affects the speaker. Disconnect to stop microphone capture.

The screenshots and videos below show earlier versions of the demo. Latency and cost depend on the models and workload.

# Agentic Pattern 1: Chat-Supervisor

In [chatSupervisor](src/app/agentConfigs/chatSupervisor/index.ts), the voice agent greets the user and collects information. The `gpt-6-luna` supervisor uses the Responses API to call tools and compose more complex answers. The voice agent's instructions determine which tasks it handles directly.

Video walkthrough: [https://x.com/noahmacca/status/1927014156152058075](https://x.com/noahmacca/status/1927014156152058075)

## Example
![Screenshot of the Chat Supervisor Flow](/public/screenshot_chat_supervisor.png)
*In this exchange, note the immediate response to collect the phone number, and the deferral to the supervisor agent to handle the tool call and formulate the response. There ~2s between the end of "give me a moment to check on that." being spoken aloud and the start of the "Thanks for waiting. Your last bill...".*

## Schematic
```mermaid
sequenceDiagram
    participant User
    participant ChatAgent as Chat Agent<br/>(gpt-realtime-2.1)
    participant Supervisor as Supervisor Agent<br/>(gpt-6-luna)
    participant Tool as Tool

    alt Basic chat or info collection
        User->>ChatAgent: User message
        ChatAgent->>User: Responds directly
    else Requires higher intelligence and/or tool call
        User->>ChatAgent: User message
        ChatAgent->>User: "Let me think"
        ChatAgent->>Supervisor: Forwards message/context
        alt Tool call needed
            Supervisor->>Tool: Calls tool
            Tool->>Supervisor: Returns result
        end
        Supervisor->>ChatAgent: Returns response
        ChatAgent->>User: Delivers response
    end
```

## Benefits
- **Simpler onboarding.** If you already have a performant text-based chat agent, you can give that same prompt and set of tools to the supervisor agent, and make some tweaks to the chat agent prompt, you'll have a natural voice agent that will perform on par with your text agent.
- **Simple ramp to a full realtime agent**: Rather than switching your whole agent to the realtime api, you can move one task at a time, taking time to validate and build trust for each before deploying to production.
- **Tool use.** The supervisor can call a tool, inspect the result, and call another tool before replying. The demo limits each request to five rounds of tool calls.
- **User experience**: It's a more natural conversational experience than using a stitched model architecture, where response latency is often 1.5s or longer after a user has finished speaking. In this architecture, the model responds to the user right away, even if it has to lean on the supervisor agent.
  - However, more assistant responses will start with "Let me think", rather than responding immediately with the full response.

## Modifying for your own agent
1. Update [supervisorAgent](src/app/agentConfigs/chatSupervisor/supervisorAgent.ts).
  - Add your existing text agent prompt and tools if you already have them. This should contain the "meat" of your voice agent logic and be very specific with what it should/shouldn't do and how exactly it should respond. Add this information below `==== Domain-Specific Agent Instructions ====`.
  - You should likely update this prompt to be more appropriate for voice, for example with instructions to be concise and avoiding long lists of items.
2. Update [chatAgent](src/app/agentConfigs/chatSupervisor/index.ts).
  - Customize the chatAgent instructions with your own tone, greeting, etc.
  - Under `### Supervisor Agent Tools` in the chat agent's inline `instructions`, briefly describe each supervisor tool and its parameters using the sample's YAML format. The chat agent uses these descriptions to collect inputs without calling the tools directly. Define and implement the tools in `supervisorAgent.ts`.
  - You can modify the decision boundary by adding new items to the `# Allow List of Permitted Actions` section.
3. To compare costs, try `gpt-realtime-2.1-mini` in the shared session settings. Measure latency, usage, and tool accuracy on the same conversations.

# Agentic Pattern 2: Sequential Handoffs

This pattern is inspired by [OpenAI Swarm](https://github.com/openai/swarm) and involves the sequential handoff of a user between specialized agents. Handoffs are decided by the model and coordinated via tool calls, and possible handoffs are defined explicitly in an agent graph. A handoff triggers a session.update event with new instructions and tools. This pattern is effective for handling a variety of user intents with specialist agents, each of which might have long instructions and numerous tools.

Here's a [video walkthrough](https://x.com/OpenAIDevs/status/1880306081517432936) showing how it works. You should be able to use this repo to prototype your own multi-agent realtime voice app in less than 20 minutes!

![Screenshot of the Realtime API Agents Demo](/public/screenshot_handoff.png)
*In this simple example, the user is transferred from a greeter agent to a haiku agent. See below for the simple, full configuration of this flow.*

Configuration in [src/app/agentConfigs/simpleHandoff.ts](src/app/agentConfigs/simpleHandoff.ts).
```typescript
import { RealtimeAgent } from '@openai/agents/realtime';

// Define agents using the OpenAI Agents SDK
export const haikuWriterAgent = new RealtimeAgent({
  name: 'haikuWriter',
  handoffDescription: 'Agent that writes haikus.', // Context for the agent_transfer tool
  instructions:
    'Ask the user for a topic, then reply with a haiku about that topic.',
  tools: [],
  handoffs: [],
});

export const greeterAgent = new RealtimeAgent({
  name: 'greeter',
  handoffDescription: 'Agent that greets the user.',
  instructions:
    "Please greet the user and ask them if they'd like a haiku. If yes, hand off to the 'haikuWriter' agent.",
  tools: [],
  handoffs: [haikuWriterAgent], // Define which agents this agent can hand off to
});

// An Agent Set is just an array of the agents that participate in the scenario
export default [greeterAgent, haikuWriterAgent];
```
## CustomerServiceRetail Flow

This is a more complex, representative implementation that illustrates a customer service flow, with the following features:
- A more complex agent graph with agents for user authentication, returns, sales, and a placeholder human agent for escalations.
- The [returns agent](src/app/agentConfigs/customerServiceRetail/returns.ts) asks `gpt-6.2-sol` to assess eligibility through the Responses API. This simulates a return decision and does not submit a real return.
- Prompting models to follow a state machine, for example to accurately collect things like names and phone numbers with confirmation character by character to authenticate a user.
  - To test this flow, say that you'd like to return your snowboard and go through the necessary prompts!

The [retail scenario](src/app/agentConfigs/customerServiceRetail/index.ts) configures four `RealtimeAgent` instances. Each agent’s `handoffs` array includes the other three, so any specialist can transfer directly to another. The [scenario registry](src/app/agentConfigs/index.ts) exposes the resulting `customerServiceRetailScenario` array as `customerServiceRetail`.
The SDK uses each agent's `handoffs` list to generate transfer tools. The browser updates its agent selector from the destination of the `agent_handoff` event.

## Schematic

This diagram illustrates a more advanced interaction flow defined in `src/app/agentConfigs/customerServiceRetail/`, including detailed events.

<details>
<summary><strong>Show CustomerServiceRetail Flow Diagram</strong></summary>

```mermaid
sequenceDiagram
    participant User
    participant WebClient as Next.js Client
    participant NextAPI as Next.js API routes
    participant RealtimeAPI as OpenAI Realtime API (gpt-realtime-2.1)
    participant AgentManager as Agents SDK
    participant Escalation as Responses API (gpt-6.2-sol)

    Note over WebClient: User navigates to ?agentConfig=customerServiceRetail
    User->>WebClient: Open Page
    WebClient->>NextAPI: POST /api/session
    NextAPI->>RealtimeAPI: POST /v1/realtime/client_secrets
    RealtimeAPI->>NextAPI: Returns client secret
    NextAPI->>WebClient: Returns value and expires_at

    Note right of WebClient: Start RTC handshake
    WebClient->>RealtimeAPI: POST /v1/realtime/calls (SDP offer)
    RealtimeAPI->>WebClient: SDP answer
    WebClient->>WebClient: DataChannel "oai-events" established

    Note over AgentManager: Default agent is "authentication"
    User->>WebClient: "Hi, I'd like to return my snowboard."
    WebClient->>AgentManager: conversation.item.create (role=user)
    WebClient->>RealtimeAPI: {type: "conversation.item.create"}
    WebClient->>RealtimeAPI: {type: "response.create"}

    RealtimeAPI->>AgentManager: authenticate_user_information
    AgentManager->>RealtimeAPI: function_call_output

    Note over AgentManager: After user is authenticated
    RealtimeAPI->>AgentManager: transfer_to_returns
    AgentManager->>RealtimeAPI: session.update with returns instructions and tools
    AgentManager-->>WebClient: agent_handoff to returns

    RealtimeAPI->>AgentManager: checkEligibilityAndPossiblyInitiateReturn
    AgentManager->>NextAPI: POST /api/responses
    NextAPI->>Escalation: POST /v1/responses
    Escalation->>NextAPI: Eligibility decision or request for more information
    NextAPI->>AgentManager: Return assessment
    AgentManager->>RealtimeAPI: function_call_output
    RealtimeAPI->>WebClient: Spoken answer and transcript
    WebClient->>User: Displays final verdict
```

</details>

# Other Info
## Next Steps
- You can copy these templates to make your own multi-agent voice app! Once you make a new agent set config, add it to `src/app/agentConfigs/index.ts` and you should be able to select it in the UI in the "Scenario" dropdown menu.
- Each agentConfig can define instructions, tools, and toolLogic. By default all tool calls simply return `True`, unless you define the toolLogic, which will run your specific tool logic and return an object to the conversation (e.g. for retrieved RAG context).
- If you want help creating your own prompt using the conventions shown in customerServiceRetail, including defining a state machine, we've included a metaprompt [here](src/app/agentConfigs/voiceAgentMetaprompt.txt), or you can use our [Voice Agent Metaprompter GPT](https://chatgpt.com/g/g-678865c9fb5c81918fa28699735dd08e-voice-agent-metaprompt-gpt)

## Output Guardrails
The [output guardrail](src/app/agentConfigs/guardrails.ts) uses `gpt-6-luna` with a strict classification schema. It runs alongside the audio stream, so a listener may hear some speech before an interruption. On a rejection, the SDK interrupts the response and sends corrective feedback. The [history handler](src/app/hooks/useHandleSessionHistory.ts) uses the event's item ID to mark the affected message. A failed or incomplete classification disconnects the demo and shows an error.

## Navigating the UI
- You can select agent scenarios in the Scenario dropdown, and automatically switch to a specific agent with the Agent dropdown.
- The conversation transcript is on the left, including tool calls, tool call responses, and agent changes. Click to expand non-message elements.
- The event log is on the right, showing both client and server events. Click to see the full payload.
- On the bottom, you can disconnect, toggle between automated voice-activity detection or PTT, turn off audio playback, and toggle logs.

## Pull Requests

Feel free to open an issue or pull request and we'll do our best to review it. The spirit of this repo is to demonstrate the core logic for new agentic flows; PRs that go beyond this core scope will likely not be merged.

# Core Contributors
- Noah MacCallum - [noahmacca](https://x.com/noahmacca)
- Ilan Bigio - [ibigio](https://github.com/ibigio)
- Brian Fioca - [bfioca](https://github.com/bfioca)
