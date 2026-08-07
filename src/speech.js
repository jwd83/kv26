export class OrderedSpeechQueue {
  constructor({ maxQueued, prepare, play, dispose = async () => {}, onError = () => {} }) {
    if (!Number.isSafeInteger(maxQueued) || maxQueued < 1) {
      throw new RangeError("maxQueued must be a positive integer");
    }

    this.maxQueued = maxQueued;
    this.prepare = prepare;
    this.play = play;
    this.dispose = dispose;
    this.onError = onError;
    this.incoming = [];
    this.ready = [];
    this.preparing = null;
    this.playing = null;
    this.prepareWorker = null;
    this.playbackWorker = null;
    this.closed = false;
  }

  canEnqueue() {
    return !this.closed && this.size() < this.maxQueued;
  }

  enqueue(item) {
    if (!this.canEnqueue()) {
      return false;
    }

    this.incoming.push(item);
    this.startPrepareWorker();
    return true;
  }

  size() {
    return this.incoming.length + this.ready.length + (this.preparing === null ? 0 : 1);
  }

  async onIdle() {
    while (!this.isIdle()) {
      const workers = [this.prepareWorker, this.playbackWorker].filter(Boolean);
      if (workers.length === 0) {
        await new Promise((resolve) => setImmediate(resolve));
        continue;
      }
      await Promise.allSettled(workers);
    }
  }

  async close() {
    if (!this.closed) {
      this.closed = true;
      this.incoming = [];
      const discarded = this.ready.splice(0);
      await Promise.allSettled(discarded.map((entry) => this.disposeEntry(entry)));
    }

    await this.onIdle();
  }

  isIdle() {
    return this.incoming.length === 0
      && this.ready.length === 0
      && this.preparing === null
      && this.playing === null
      && this.prepareWorker === null
      && this.playbackWorker === null;
  }

  startPrepareWorker() {
    if (this.closed || this.prepareWorker !== null || this.incoming.length === 0) {
      return;
    }

    const worker = this.runPrepareWorker();
    this.prepareWorker = worker;
    worker.then(
      () => this.finishPrepareWorker(worker),
      (error) => {
        this.reportError(error, null, "prepare worker");
        this.finishPrepareWorker(worker);
      },
    );
  }

  finishPrepareWorker(worker) {
    if (this.prepareWorker === worker) {
      this.prepareWorker = null;
    }
    this.startPrepareWorker();
  }

  async runPrepareWorker() {
    while (!this.closed && this.incoming.length > 0) {
      const item = this.incoming.shift();
      this.preparing = item;
      let prepared;
      try {
        prepared = await this.prepare(item);
      } catch (error) {
        this.reportError(error, item, "prepare");
        this.preparing = null;
        continue;
      }
      this.preparing = null;

      const entry = { item, prepared };
      if (this.closed) {
        await this.disposeEntry(entry);
        continue;
      }

      this.ready.push(entry);
      this.startPlaybackWorker();
    }
  }

  startPlaybackWorker() {
    if (this.closed || this.playbackWorker !== null || this.ready.length === 0) {
      return;
    }

    const worker = this.runPlaybackWorker();
    this.playbackWorker = worker;
    worker.then(
      () => this.finishPlaybackWorker(worker),
      (error) => {
        this.reportError(error, null, "playback worker");
        this.finishPlaybackWorker(worker);
      },
    );
  }

  finishPlaybackWorker(worker) {
    if (this.playbackWorker === worker) {
      this.playbackWorker = null;
    }
    this.startPlaybackWorker();
  }

  async runPlaybackWorker() {
    while (!this.closed && this.ready.length > 0) {
      const entry = this.ready.shift();
      this.playing = entry;
      try {
        await this.play(entry.prepared, entry.item);
      } catch (error) {
        this.reportError(error, entry.item, "play");
      } finally {
        await this.disposeEntry(entry);
        this.playing = null;
      }
    }
  }

  async disposeEntry(entry) {
    try {
      await this.dispose(entry.prepared, entry.item);
    } catch (error) {
      this.reportError(error, entry.item, "dispose");
    }
  }

  reportError(error, item, stage) {
    try {
      this.onError(error, item, stage);
    } catch (reportingError) {
      console.error("Speech queue error reporter failed:", reportingError);
    }
  }
}

export class SpeakerAnnouncementTracker {
  constructor(cooldownMs = 60_000) {
    if (!Number.isSafeInteger(cooldownMs) || cooldownMs < 0) {
      throw new RangeError("cooldownMs must be a non-negative integer");
    }
    this.cooldownMs = cooldownMs;
    this.rooms = new Map();
    this.lastRoomId = null;
    this.lastSpeakerId = null;
  }

  format({ announcement, receivedAt, roomId, speakerId, text }) {
    const previous = this.rooms.get(roomId);
    const roomWasInactive = previous !== undefined
      && receivedAt - previous.receivedAt >= this.cooldownMs;
    const turnChanged = this.lastRoomId !== roomId || this.lastSpeakerId !== speakerId;
    const announce = previous === undefined || turnChanged || roomWasInactive;

    this.rooms.set(roomId, { receivedAt });
    this.lastRoomId = roomId;
    this.lastSpeakerId = speakerId;
    return announce ? `${announcement} ${text}` : text;
  }
}
