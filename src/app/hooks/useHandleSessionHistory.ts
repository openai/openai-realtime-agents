"use client";

import type { protocol } from "@openai/agents";
import { useRef } from "react";
import { useEvent } from "@/app/contexts/EventContext";
import { useTranscript } from "@/app/contexts/TranscriptContext";
import type { SpeechDecision } from "@/app/lib/addressedSpeech";
import { extractMessageText } from "@/app/lib/realtime";
import type { TranscriptItem } from "@/app/types";

export function useHandleSessionHistory() {
  const {
    addTranscriptBreadcrumb,
    citeTranscriptMessage,
    addTranscriptMessage,
    updateTranscriptMessage,
    updateTranscriptItem,
  } = useTranscript();

  const { logServerEvent } = useEvent();

  /* ----------------------- helpers ------------------------- */

  const maybeParseJson = (val: any) => {
    if (typeof val === "string") {
      try {
        return JSON.parse(val);
      } catch {
        return val;
      }
    }
    return val;
  };

  const getGuardrailFeedback = (text: string) => {
    return text.match(/^Failure Details: (\{.*\})\./m)?.[1];
  };

  /* ----------------------- event handlers ------------------------- */

  // Update one row per lookup, even when two calls finish out of order.
  function startWebSearch(query: string, searchResponseId?: string) {
    const id = addTranscriptBreadcrumb("Searching the web…", { query });
    return (title: string, sources?: TranscriptItem["sources"]) => {
      updateTranscriptItem(id, { title, sources, searchResponseId });
    };
  }

  function handleAgentToolStart(
    _context: unknown,
    _agent: unknown,
    tool: { name: string },
    { toolCall }: { toolCall: protocol.ToolCallItem },
  ) {
    if (toolCall.type !== "function_call" || tool.name === "searchWeb") return;
    addTranscriptBreadcrumb(`function call: ${tool.name}`, maybeParseJson(toolCall.arguments));
  }

  function handleAgentToolEnd(
    _context: unknown,
    _agent: unknown,
    tool: { name: string },
    result: string,
  ) {
    if (tool.name === "searchWeb") return;
    addTranscriptBreadcrumb(`function call result: ${tool.name}`, maybeParseJson(result));
  }

  function handleHistoryAdded(item: any, hiddenSpeech = false) {
    if (!item || item.type !== "message") return;

    const { itemId, role, content = [] } = item;
    if (itemId && role) {
      const isUser = role === "user";
      let text = extractMessageText(content);

      if (isUser && !text) {
        text = "[Transcribing...]";
      }

      // If the guardrail has been tripped, this message is a message that gets sent to the
      // assistant to correct it, so we add it as a breadcrumb instead of a message.
      const guardrailMessage = getGuardrailFeedback(text);
      if (guardrailMessage) {
        const failureDetails = maybeParseJson(guardrailMessage);
        addTranscriptBreadcrumb("Output Guardrail Active", { details: failureDetails });
      } else {
        addTranscriptMessage(itemId, role, text, hiddenSpeech);
      }
    }
  }

  function handleHistoryUpdated(items: any[]) {
    items.forEach((item: any) => {
      if (!item || item.type !== "message") return;

      const { itemId, content = [] } = item;

      const text = extractMessageText(content);

      if (text) {
        updateTranscriptMessage(itemId, text, false);
      }
    });
  }

  function handleTranscriptionDelta(item: any) {
    const itemId = item.item_id;
    const deltaText = item.delta || "";
    if (itemId) {
      updateTranscriptMessage(itemId, deltaText, true);
    }
  }

  function handleTranscriptionCompleted(item: any) {
    // History updates don't reliably end in a completed item,
    // so we need to handle finishing up when the transcription is completed.
    const itemId = item.item_id;
    if (itemId) {
      const failed = item.type === "conversation.item.input_audio_transcription.failed";
      const title = failed ? "[Transcription failed]" : item.transcript?.trim() || "[inaudible]";
      updateTranscriptItem(itemId, { title, status: "DONE" });
    }
  }

  function handleSpeechDecision(itemId: string, decision: SpeechDecision) {
    if (decision === "accepted") {
      updateTranscriptItem(itemId, { isHidden: false });
      return;
    }
    addTranscriptBreadcrumb(
      decision === "ignored"
        ? "Speech ignored"
        : "Could not check speech. Try again or type your message.",
    );
  }

  function handleGuardrailTripped(
    _context: unknown,
    _agent: unknown,
    guardrail: any,
    { itemId }: { itemId: string },
  ) {
    const moderation = guardrail.result.output.outputInfo;
    logServerEvent({ type: "guardrail_tripped", payload: moderation });
    updateTranscriptItem(itemId, {
      guardrailResult: {
        status: "DONE",
        category: moderation.moderationCategory,
        rationale: moderation.moderationRationale,
        testText: moderation.testText,
      },
    });
  }

  const handlersRef = useRef({
    startWebSearch,
    citeTranscriptMessage,
    handleAgentToolStart,
    handleAgentToolEnd,
    handleHistoryUpdated,
    handleHistoryAdded,
    handleTranscriptionDelta,
    handleTranscriptionCompleted,
    handleSpeechDecision,
    handleGuardrailTripped,
  });

  return handlersRef;
}
