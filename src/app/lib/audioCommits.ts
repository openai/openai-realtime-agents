import type { TransportEvent } from '@openai/agents/realtime';

// Successful commits are acknowledged in order, without the client event ID.
// Keep interrupted commits in the queue so a late acknowledgement cannot
// trigger a reply to a newer turn.
export class AudioCommits {
  private readonly queue: string[] = [];
  private current?: string;

  commit(send: (id: string) => void) {
    this.interrupt();
    const id = crypto.randomUUID();
    send(id);
    this.queue.push(id);
    this.current = id;
    return id;
  }

  interrupt() {
    this.current = undefined;
  }

  shouldReply(event: TransportEvent) {
    if (!this.queue.length) return false;
    if (event.type === 'input_audio_buffer.committed') {
      if (this.queue.shift() !== this.current) return false;
      this.interrupt();
      return true;
    }
    if (event.type === 'error') {
      const error = event.error;
      const id =
        error?.event_id ??
        (error?.code === 'input_audio_buffer_commit_empty' ? this.queue[0] : undefined);
      const index = id ? this.queue.indexOf(id) : -1;
      if (index >= 0) this.queue.splice(index, 1);
      if (id === this.current) this.interrupt();
    }
    if (event.type === 'input_audio_buffer.speech_started') this.interrupt();
    return false;
  }
}
