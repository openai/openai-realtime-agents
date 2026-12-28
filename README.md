# Realtime API Agents Demo

This is a demonstration of more advanced patterns for voice agents, using the OpenAI Realtime API and the OpenAI Agents SDK.

For an offline example, run `npm run dev` after installing dependencies and open [Speaker and wake phrase](http://localhost:3000/input-gate). Try simulated speaker matching, manual confirmation and separate approval for each note without a microphone or API key. [See how to connect local detectors to a Realtime agent](src/app/input-gate/README.md).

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

1. Install Node.js 22.x (at least 22.13) or Node.js 24 or later and run `npm ci`. Run `npm test` for offline checks with mocked API responses.
2. Copy [.env.sample](.env.sample) to `.env` and set `OPENAI_API_KEY` for your project, or export it in your shell. Keep your key on the server.
3. Run `npm run dev` and open [localhost:3000](http://localhost:3000). Choose a scenario and starting agent. The default scenario is **Chat supervisor** (`chatSupervisor`).
4. Review the model IDs and [pricing](https://developers.openai.com/api/docs/pricing), then click **Connect**. This starts local recording and, by default, a billable greeting. Transcription and Responses calls also incur charges.

Browsers block microphone access over plain HTTP on a LAN IP address. Use `localhost` on the machine running the demo. For another device, serve the demo over HTTPS with a certificate that device trusts.

`/api/session` and `/api/responses` require same-origin POSTs from `localhost`, `127.0.0.1` or `[::1]` by default. The session route rejects expired client secrets. The Responses route requires `Content-Type: application/json`.

To use another host, set `DEMO_ORIGIN` in `.env` to the exact browser origin (for example, `https://demo.example.com`, with no path or trailing slash) and restart the server. This replaces the local defaults. If you run behind a reverse proxy, preserve the public host, port and protocol.

Keep the demo local or protect both API routes with authentication and rate limits before deployment.

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` to check a change. The type check uses TypeScript 7.

Biome checks lint rules, formatting, and import order with `npm run lint`. Run `npm run format` to format files or `npm run lint:fix` to also organize imports and apply safe lint fixes.

### Choosing models

The [defaults](src/app/lib/models.ts) work with just an API key if your project has access. To change a model, uncomment its setting in `.env`, enter the model ID, restart the server and reload the page. The model IDs are visible in the browser. The server selects the Responses model for each task and does not switch to another model on error.

| Optional setting             | Default               | Used for                                          |
| ---------------------------- | --------------------- | ------------------------------------------------- |
| `OPENAI_REALTIME_MODEL`      | `gpt-realtime-2.1`    | Voice conversations                               |
| `OPENAI_TRANSCRIPTION_MODEL` | `gpt-live-transcribe` | Input transcripts                                 |
| `OPENAI_SUPERVISOR_MODEL`    | `gpt-6-luna`          | Chat-Supervisor replies and optional web searches |
| `OPENAI_GUARDRAIL_MODEL`     | `gpt-6-luna`          | Structured output checks in every scenario        |
| `OPENAI_RETURNS_MODEL`       | `gpt-6.2-sol`         | Retail eligibility decisions                      |

If a request fails, check project access, [model capabilities](https://developers.openai.com/api/docs/models) and the [shutdown schedule](https://developers.openai.com/api/docs/deprecations). The supervisor needs function calling and the guardrail needs structured outputs.

The [server](src/app/api/session/route.ts) mints a short-lived client secret. The browser checks the model settings against the ones shown before connecting, then passes the secret to the Agents SDK for WebRTC. This is a speech-to-speech session. By default, voice activity detection starts replies automatically. [Standalone live transcription sessions](https://developers.openai.com/api/docs/guides/realtime-transcription) require manual commits.

### Choosing when the agent speaks

- **Push to talk** keeps the microphone muted until you hold **Talk** with a pointer, Space or Enter. Release to send the turn. You can change this before connecting or during an ordinary call. The setting survives handoffs and reconnects.
- **Only reply when addressed** starts the call quietly. With push to talk off, select it before connecting. Try “Sam, did you order dinner?” followed by “Hey GPT, can you help me with my bill?” The agent should ignore the first turn and answer the second. You can answer a follow-up question without repeating “Hey GPT.” Typed messages still work.

In the second mode, [server VAD](src/app/lib/realtime.ts) still detects speech, but automatic replies and interruptions are off. The [speech check](src/app/lib/addressedSpeech.ts) sends each nonempty final transcript and the end of the agent’s most recent reply (up to 30 seconds old) to the configured guardrail model. This adds latency and a billable Responses request. The demo waits for pending decisions and removal of rejected audio items before requesting a reply. If a check fails, the agent stays quiet. If removal cannot be confirmed, the call ends.

**Waiting for quiet** means a reply is on hold until speech ends and all checks finish. Continuous chatter can delay even typed requests indefinitely. In a busy room, disconnect and choose push to talk to control microphone input.

The check can misjudge unclear or overlapping speech. It does not identify speakers or authorize tools. Audio still goes to Realtime, and ignored speech may appear in event logs and the local recording.

The demo records both sides of the conversation locally using the same microphone stream as the SDK. Audio playback only affects the speaker. Disconnect to stop microphone capture.

The screenshots and videos below show earlier versions of the demo. Latency and cost depend on the models and workload.

## Try web search

Set `ENABLE_WEB_SEARCH=true` in `.env`, restart the server, and select **Web search**. The scenario uses `OPENAI_SUPERVISOR_MODEL`, which must support [hosted web search](https://developers.openai.com/api/docs/guides/tools-web-search). Searches incur [tool and model charges](https://developers.openai.com/api/docs/pricing#built-in-tools). Use public questions only.

Ask “What was the LTS codename for Node.js 22? Check nodejs.org.” Expand **Web sources** in the transcript to inspect the query. Follow the link on the answer to check the source. Interrupt a lookup to cancel it.

The [Realtime agent](src/app/agentConfigs/webSearch.ts) calls a local `searchWeb` function. The [server](src/app/api/responses/webSearch.ts) sends only the generated query to the Responses API, requires one search and checks for a completed `web_search_call` and URL citations. If it can’t find a cited answer, the agent should say so. The default customer service scenarios keep their existing tools.

# Agentic Pattern 1: Chat-Supervisor

In [chatSupervisor](src/app/agentConfigs/chatSupervisor/index.ts), the voice agent greets the user and collects information. The supervisor uses the Responses API to call tools and compose more complex answers. The voice agent's instructions determine which tasks it handles directly.

Video walkthrough: [https://x.com/noahmacca/status/1927014156152058075](https://x.com/noahmacca/status/1927014156152058075)

## Example

![Screenshot of the Chat Supervisor Flow](/public/screenshot_chat_supervisor.png)
_In this exchange, note the immediate response to collect the phone number, and the deferral to the supervisor agent to handle the tool call and formulate the response. There ~2s between the end of "give me a moment to check on that." being spoken aloud and the start of the "Thanks for waiting. Your last bill..."._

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
3. To compare costs, set `OPENAI_REALTIME_MODEL=gpt-realtime-2.1-mini`. Measure latency, usage, and tool accuracy on the same conversations.

# Agentic Pattern 2: Sequential Handoffs

This pattern is inspired by [OpenAI Swarm](https://github.com/openai/swarm) and involves the sequential handoff of a user between specialized agents. Handoffs are decided by the model and coordinated via tool calls, and possible handoffs are defined explicitly in an agent graph. A handoff triggers a session.update event with new instructions and tools. This pattern is effective for handling a variety of user intents with specialist agents, each of which might have long instructions and numerous tools.

Here's a [video walkthrough](https://x.com/OpenAIDevs/status/1880306081517432936) showing how it works. You should be able to use this repo to prototype your own multi-agent realtime voice app in less than 20 minutes!

![Screenshot of the Realtime API Agents Demo](/public/screenshot_handoff.png)
_In this simple example, the user is transferred from a greeter agent to a haiku agent. See below for the simple, full configuration of this flow._

Configuration in [src/app/agentConfigs/simpleHandoff.ts](src/app/agentConfigs/simpleHandoff.ts).

```typescript
import { RealtimeAgent } from '@openai/agents/realtime';

// Define agents using the OpenAI Agents SDK
export const haikuWriterAgent = new RealtimeAgent({
  name: 'haikuWriter',
  handoffDescription: 'Agent that writes haikus.', // Context for the agent_transfer tool
  instructions: 'Ask the user for a topic, then reply with a haiku about that topic.',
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

Choose **Retail support** (`customerServiceRetail`) and say “I'd like to return my snowboard.” **Use made-up details only.** The [returns agent](src/app/agentConfigs/customerServiceRetail/returns.ts) uses the Responses API to assess eligibility without submitting a real return.

The [authentication prompt](src/app/agentConfigs/customerServiceRetail/authentication.ts) describes the conversation steps. The model decides when to advance. The demo does not track or enforce those steps in code. Its verification, address and offer tools always return success without checking identity or saving anything.

The [retail scenario](src/app/agentConfigs/customerServiceRetail/index.ts) connects four agents for authentication, returns, sales and simulated human escalation. The SDK generates transfer tools from each agent’s `handoffs` list. Each list includes the other three agents, so the model can request a transfer before verification finishes. The browser updates its agent selector when it receives `agent_handoff`.

For production, [keep verification state on your server](https://developers.openai.com/api/docs/guides/voice-server-controls?voice-api=realtime). Advance it only after a trusted check succeeds. Enforce prerequisites on handoffs and check authorization inside each sensitive tool, even when a caller starts with a specialist. A request for a human can bypass the conversation steps without granting account access.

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
    User->>WebClient: Click Connect
    WebClient->>NextAPI: POST /api/session
    NextAPI->>RealtimeAPI: POST /v1/realtime/client_secrets
    RealtimeAPI->>NextAPI: Returns client secret
    NextAPI->>WebClient: Returns value, expires_at and model IDs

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

    Note over AgentManager: After simulated verification and the offer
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
- Define each tool with the SDK’s `tool` helper and supply an `execute` function. The [returns agent](src/app/agentConfigs/customerServiceRetail/returns.ts) passes the latest order and policy lookups to the eligibility check alongside the recent conversation.
- To describe conversation steps in your prompt, try the [retail example's metaprompt](src/app/agentConfigs/voiceAgentMetaprompt.txt) or the [Voice Agent Metaprompter GPT](https://chatgpt.com/g/g-678865c9fb5c81918fa28699735dd08e-voice-agent-metaprompt-gpt).

## Output Guardrails

The [output guardrail](src/app/agentConfigs/guardrails.ts) uses a strict classification schema. It runs alongside the audio stream, so a listener may hear some speech before an interruption. On a rejection, the SDK interrupts the response and sends corrective feedback. The [history handler](src/app/hooks/useHandleSessionHistory.ts) uses the event's item ID to mark the affected message. A failed or incomplete classification disconnects the demo and shows an error.

## Navigating the UI

- Changing the scenario, starting agent or codec ends the current call. Click **Connect** to start another. Automatic handoffs stay in the same call.
- The conversation transcript is on the left, including tool calls, tool call responses, and agent changes. Click to expand non-message elements.
- The event log is on the right, showing both client and server events. Click to see the full payload.
- On the bottom, you can disconnect, toggle between automated voice-activity detection or PTT, turn off audio playback, and toggle logs.

## Contributing

If you run into a problem while using the demo, [open an issue](https://github.com/openai/openai-realtime-agents/issues/new/choose). Tell us what you were trying to do, how you first noticed the problem, and how it affected you. See [CONTRIBUTING.md](CONTRIBUTING.md) for an example and what we review. Only repository collaborators can open pull requests.

# Core Contributors

- Noah MacCallum - [noahmacca](https://x.com/noahmacca)
- Ilan Bigio - [ibigio](https://github.com/ibigio)
- Brian Fioca - [bfioca](https://github.com/bfioca)
