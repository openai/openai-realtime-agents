import { useRef } from "react";
import { closeAudioContext, convertWebMBlobToWav } from "../lib/audioUtils";

function useAudioDownload() {
  const activeRecordingRef = useRef<{
    recorder: MediaRecorder;
    chunks: Blob[];
    release: () => void;
  } | null>(null);
  const lastStartedChunksRef = useRef<Blob[]>([]);
  const startIdRef = useRef(0);

  /**
   * Starts recording by combining the provided remote stream with
   * the microphone audio.
   * @param remoteStream - The remote MediaStream (e.g., from the audio element).
   */
  const startRecording = async (remoteStream: MediaStream) => {
    stopRecording();
    const startId = startIdRef.current;
    let micStream: MediaStream | undefined;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      // Continue with just the remote audio.
      console.error("Error getting microphone stream:", err);
    }

    // Both an explicit stop and the browser's stop event can release this mix.
    let audioContext: AudioContext | undefined;
    const release = () => {
      micStream?.getTracks().forEach((track) => track.stop());
      micStream = undefined;
      if (audioContext) void closeAudioContext(audioContext);
      audioContext = undefined;
    };

    // A disconnect or newer start can supersede a pending microphone request.
    if (startId !== startIdRef.current) {
      release();
      return;
    }

    try {
      audioContext = new AudioContext();
      const destination = audioContext.createMediaStreamDestination();
      audioContext.createMediaStreamSource(remoteStream).connect(destination);
      if (micStream) {
        audioContext.createMediaStreamSource(micStream).connect(destination);
      }

      const recorder = new MediaRecorder(destination.stream, {
        mimeType: "audio/webm",
      });
      const chunks: Blob[] = [];
      const recording = { recorder, chunks, release };

      // Startup can fail asynchronously before the browser fires "start".
      recorder.onstart = () => {
        if (activeRecordingRef.current === recording) {
          lastStartedChunksRef.current = chunks;
        }
      };
      // Final chunks can arrive after another recorder has started.
      recorder.ondataavailable = ({ data }) => {
        if (data.size > 0) chunks.push(data);
      };
      recorder.onstop = () => {
        release();
        if (activeRecordingRef.current === recording) {
          activeRecordingRef.current = null;
        }
      };
      recorder.start();
      activeRecordingRef.current = recording;
    } catch (err) {
      release();
      console.error("Error starting audio recording:", err);
    }
  };

  /**
   * Stops the MediaRecorder, if active.
   */
  const stopRecording = () => {
    startIdRef.current++;
    const active = activeRecordingRef.current;
    if (!active) return;

    try {
      // stop() queues the final dataavailable event before the stop event.
      if (active.recorder.state !== "inactive") {
        active.recorder.stop();
      }
    } finally {
      active.release();
    }
  };

  /**
   * Initiates download of the recording after converting from WebM to WAV.
   * If the recorder is still active, we request its latest data before downloading.
   */
  const downloadRecording = async () => {
    // Stay with the selected recording while waiting for its latest chunk.
    const active = activeRecordingRef.current;
    const chunks = active?.chunks ?? lastStartedChunksRef.current;
    if (active?.recorder.state === "recording") {
      active.recorder.requestData();
      // Allow a short delay for ondataavailable to fire.
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (chunks.length === 0) {
      console.warn("No recorded chunks found to download.");
      return;
    }

    // Combine the recorded chunks into a single WebM blob.
    const webmBlob = new Blob(chunks, { type: "audio/webm" });

    try {
      // Convert the WebM blob into a WAV blob.
      const wavBlob = await convertWebMBlobToWav(webmBlob);
      const url = URL.createObjectURL(wavBlob);

      // Generate a formatted datetime string (replace characters not allowed in filenames).
      const now = new Date().toISOString().replace(/[:.]/g, "-");

      // Create an invisible anchor element and trigger the download.
      const a = document.createElement("a");
      a.style.display = "none";
      a.href = url;
      a.download = `realtime_agents_audio_${now}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      // Clean up the blob URL after a short delay.
      setTimeout(() => URL.revokeObjectURL(url), 100);
    } catch (err) {
      console.error("Error converting recording to WAV:", err);
    }
  };

  return { startRecording, stopRecording, downloadRecording };
}

export default useAudioDownload;
