import { NextResponse } from "next/server";
import OpenAI from "openai";
import { migrationGuide, realtimeModel, shutdownNotice, transcriptionModel } from "@/app/models";

export async function GET() {
  if (!realtimeModel) {
    return NextResponse.json({
      error: `Set NEXT_PUBLIC_OPENAI_REALTIME_MODEL to an available GA model such as gpt-realtime-2.1. ${migrationGuide}`,
    }, { status: 400 });
  }
  try {
    const client = new OpenAI({ maxRetries: 0 });
    const { value, session } = await client.realtime.clientSecrets.create({
      session: {
        type: "realtime",
        model: realtimeModel,
        audio: { input: { transcription: { model: transcriptionModel } } },
      },
    });
    if (!value?.startsWith("ek_") || session?.type !== "realtime" ||
        session.model !== realtimeModel ||
        session.audio?.input?.transcription?.model !== transcriptionModel) {
      return NextResponse.json({ error: "Session doesn't match the selected models." }, { status: 502 });
    }
    return NextResponse.json(
      { value, model: session.model, transcriptionModel },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const status = error instanceof OpenAI.APIError ? error.status ?? 502 : 500;
    const denied = error instanceof OpenAI.APIError && error.code === "model_not_found";
    return NextResponse.json(
      denied
        ? { code: "model_not_found", error: `Check this project's model access. ${shutdownNotice(realtimeModel) ?? ""} ${migrationGuide}` }
        : { error: `Could not start a Realtime session (${status}).` },
      { status }
    );
  }
}
