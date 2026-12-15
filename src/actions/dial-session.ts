export type DialTarget = {
  id: string;
  setFeedback(feedback: Record<string, unknown>): Promise<void>;
  setSettings(settings: Record<string, unknown>): Promise<void>;
  showAlert(): Promise<void>;
};

type Frame = (direction: -1 | 1, progress: number) => string;

export type DialBehavior<State, Settings> = {
  render(state: State, settings: Settings): string;
  samePages(previous: State, next: State, settings: Settings): boolean;
  turn(state: State, settings: Settings, ticks: number): { settings: Settings; frame: Frame } | undefined;
};

/** One session per visible dial. Reusing the host ID never revives a closed session. */
export class DialSession<State, Settings extends Record<string, unknown>> {
  readonly #unsubscribe: () => void;
  #closed = false;
  #revision = 0;
  #settingsRevision = 0;
  #write: Promise<void> | undefined;
  #inFlight: Settings | undefined;
  #rotation: Promise<void> | undefined;
  #ticks = 0;
  #state: State;
  // Gestures compose against pending input. Redraws use only host-confirmed settings.
  #confirmed: Settings;
  #settings: Settings;

  constructor(
    private readonly target: DialTarget,
    settings: Settings,
    initial: State,
    private readonly behavior: DialBehavior<State, Settings>,
    subscribe: (receive: (state: State) => void) => () => void,
  ) {
    this.#confirmed = this.#settings = settings;
    this.#state = initial;
    this.#unsubscribe = subscribe(state => {
      if (this.#closed) return;
      // Retire old frames on every reading, but keep input while the pages still match.
      this.#revision++;
      if ((this.#ticks !== 0 || this.#write !== undefined) && !behavior.samePages(this.#state, state, this.#settings)) {
        this.#ticks = 0;
        this.#settingsRevision++;
        // A change of cards cancels queued writes. An in-flight write can still succeed.
        this.#settings = this.#inFlight ?? this.#confirmed;
      }
      this.#state = state;
      this.#render();
    });
  }

  get state(): State { return this.#state; }
  get settings(): Settings { return this.#settings; }
  get confirmedSettings(): Settings { return this.#confirmed; }

  close(): void {
    this.#closed = true;
    this.#settingsRevision++;
    this.#interrupt();
    this.#unsubscribe();
  }

  settingsChanged(settings: Settings): void {
    this.#settingsRevision++;
    this.#inFlight = undefined;
    this.#interrupt();
    this.#confirmed = this.#settings = settings;
    this.#render();
  }

  async rotate(ticks: number): Promise<void> {
    if (ticks === 0 || this.#closed) return;
    this.#ticks += ticks;
    // A turn may arrive between the last loop iteration and promise cleanup.
    while (this.#rotation) await this.#rotation;
    if (!this.#ticks) return;
    this.#rotation = this.#drain();
    try {
      await this.#rotation;
    } finally {
      this.#rotation = undefined;
    }
  }

  async touch(settings: Settings): Promise<void> {
    this.#interrupt();
    await this.#persist(settings);
  }

  async press(loading: string, refresh: () => Promise<unknown>): Promise<void> {
    const revision = this.#interrupt();
    try {
      await this.#feedback(loading);
      if (this.#closed) return;
      await refresh();
      if (revision === this.#revision) this.#render();
    } catch {
      // A failed refresh can itself publish an error and advance the revision.
      if (!this.#closed) await this.#alert();
    }
  }

  #interrupt(): number {
    this.#ticks = 0;
    return ++this.#revision;
  }

  async #drain(): Promise<void> {
    while (!this.#closed && this.#ticks !== 0) {
      const ticks = this.#ticks;
      this.#ticks = 0;
      const turn = this.behavior.turn(this.#state, this.#settings, ticks);
      if (turn) await this.#persist(turn.settings, progress => turn.frame(ticks < 0 ? 1 : -1, progress));
      else if (!this.#write) this.#settings = this.#confirmed;
    }
  }

  async #save(settings: Settings): Promise<boolean> {
    const revision = this.#settingsRevision;
    // An in-flight SDK write cannot be cancelled. Order newer writes behind it.
    // A redraw or refresh can interrupt animation without cancelling a queued save.
    const save = async () => {
      if (revision !== this.#settingsRevision) return;
      this.#inFlight = settings;
      try {
        await this.target.setSettings({ ...settings });
        if (this.#inFlight === settings) this.#confirmed = settings;
      } finally {
        this.#inFlight = undefined;
      }
    };
    const write = this.#write ? this.#write.then(save, save) : save();
    this.#write = write;
    try {
      await write;
      return true;
    } catch {
      if (!this.#closed && this.#settings === settings) {
        // A queued turn still needs the intended position to compose its next move.
        if (!this.#ticks) this.#settings = this.#confirmed;
        this.#render();
        await this.#alert();
      }
      return false;
    } finally {
      if (this.#write === write) this.#write = undefined;
    }
  }

  async #persist(settings: Settings, frame?: (progress: number) => string): Promise<void> {
    this.#settings = settings;
    const revision = ++this.#revision;
    if (!(await this.#save(settings))) return;
    try {
      if (revision !== this.#revision) {
        if (!this.#closed && this.#settings === settings && this.#confirmed === settings) this.#render();
        return;
      }
      if (frame) {
        for (let i = 1; i <= 12 && revision === this.#revision; i++) {
          await this.#feedback(frame(1 - (1 - i / 13) ** 2));
          if (revision !== this.#revision) return;
          await new Promise<void>(resolve => setTimeout(resolve, 30));
        }
      }
      if (revision === this.#revision) this.#render();
    } catch {
      if (revision === this.#revision) await this.#alert();
    }
  }

  #render(): void {
    const revision = this.#revision;
    const svg = this.behavior.render(this.#state, this.#confirmed);
    void this.#feedback(svg).catch(() => {
      if (revision === this.#revision) return this.#alert();
    });
  }

  #feedback(svg: string): Promise<void> {
    return this.target.setFeedback({ canvas: `data:image/svg+xml,${encodeURIComponent(svg)}` });
  }

  async #alert(): Promise<void> {
    try {
      await this.target.showAlert();
    } catch {
      // The host can disconnect before it receives the fallback alert.
    }
  }
}

export function normalizeIndex(index: number, count: number): number {
  return count === 0 ? 0 : ((index % count) + count) % count;
}
