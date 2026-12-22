import React, { Suspense } from "react";
import { EventProvider } from "@/app/contexts/EventContext";
import { TranscriptProvider } from "@/app/contexts/TranscriptContext";
import App from "./App";
import { getModels } from "./lib/models";

// Show the model choices from the running server, including after a deployment.
export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <TranscriptProvider>
        <EventProvider>
          <App models={getModels()} webSearchEnabled={process.env.ENABLE_WEB_SEARCH === "true"} />
        </EventProvider>
      </TranscriptProvider>
    </Suspense>
  );
}
